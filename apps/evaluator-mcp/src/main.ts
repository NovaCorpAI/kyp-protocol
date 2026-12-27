#!/usr/bin/env node
/**
 * Runs the evaluator as an MCP server. Installed, the command is `kyp-evaluator`; in this
 * repository, `node src/main.ts`.
 *
 *   kyp-evaluator init [folder]           creates evaluator.seed and policy.json there; prints the public key only
 *   kyp-evaluator keygen <seed file>   creates the evaluator key; prints the public key only
 *   kyp-evaluator                         serves MCP over Streamable HTTP (default 127.0.0.1:4810, path /mcp)
 *   kyp-evaluator --stdio              serves MCP over stdio
 *   kyp-evaluator reviews              lists the payments held for the owner
 *   kyp-evaluator approve <ref>        the owner approves one: the agent's next question gets an allow
 *   kyp-evaluator reject <ref>         the owner rejects one: the agent's next question gets a block
 *   kyp-evaluator incidents            what the agent did that had to be stopped, and each payer's posture
 *   kyp-evaluator confirm <id>         the owner confirms an incident
 *   kyp-evaluator dismiss <id>         the owner calls one a false alarm: it stops counting
 *   kyp-evaluator accept <id>          the owner applies the policy change proposed from one: it rewrites the policy file
 *   kyp-evaluator resume <payer>       the owner lets a watched or stopped payer carry on
 *   kyp-evaluator export <payer>       a signed report of that payer's incidents and posture, for someone else to verify
 *
 * Environment: KYP_EVALUATOR_SEED_FILE (the file keygen wrote), KYP_POLICY_FILE,
 * KYP_EVALUATOR_ID (how relying parties name this evaluator), KYP_MCP_HOST, KYP_MCP_PORT.
 * To co-sign Stellar smart account authorizations: KYP_STELLAR_ED25519_VERIFIER (the
 * verifier contract of the accounts) and KYP_STELLAR_RPC_URL (read only, for the ledger number).
 * To let the owner resolve holds: KYP_REVIEWS_FILE, a file this process and the three review
 * commands share. The commands are the owner's door: there is no MCP tool that approves.
 * KYP_SPENDING_FILE keeps the day's allowed total, for a policy with a dailyBudget, across
 * restarts; without it the total is kept in memory and starts again at zero on restart.
 * KYP_SETTLEMENT_RPC_URL (a Stellar RPC server, read only) lets the evaluator give back to the
 * day what it allowed and nobody paid: once a verdict expired, it looks for the transfer.
 * KYP_INCIDENTS_FILE keeps what the agent did that had to be stopped. With a `posture` rule in
 * the policy, enough incidents put a payer under watch and then stop it. The running evaluator
 * reads the policy file again when it changes, so an accepted proposal applies at once.
 * KYP_OWNER_PORT adds a page for the same decisions, on 127.0.0.1 only and behind a token
 * printed at start. KYP_HOLD_WEBHOOK_URL (and optionally KYP_HOLD_WEBHOOK_SECRET) makes the
 * evaluator call that address when it holds a payment.
 * KYP_RATE_LIMIT is how many requests a minute one client address may send (600 when not set,
 * 0 for no limit): above it the answer is 429 with Retry-After. Behind a reverse proxy every
 * request has the proxy's address: limit there and set this to 0.
 *
 * Run it over HTTP, on a machine the agent does not control. Over stdio the
 * agent's host starts this process and can read its key, which makes every
 * verdict meaningless (spec 9): stdio is for trying the tool, nothing else.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { rpc } from "@stellar/stellar-sdk";
import { publicKeyFromSeed } from "kyp-protocol";
import type { EvaluatorConfig } from "./check.ts";
import { parsePolicy } from "./policy.ts";
import { accept, fileIncidents, IncidentError, label, resume, type IncidentStore } from "./incidents.ts";
import { incidentExport, ReportError } from "./report.ts";
import { holdWebhook, incidentReport, incidentWebhook, newOwnerToken, ownerConsole } from "./owner.ts";
import { decide, fileReviews, ReviewError, type ReviewStore } from "./reviews.ts";
import { LimitError, parseRateLimit, rateLimiter } from "./limit.ts";
import { fileAllowances, memoryAllowances, stellarSettlementProbe } from "./settlement.ts";
import { fileSpending } from "./spending.ts";
import { createEvaluatorServer } from "./server.ts";

const fail = (code: string, message: string, hint: string): never => {
  console.error(JSON.stringify({ code, message, hint }));
  process.exit(1);
};

async function keygen(file: string | undefined): Promise<void> {
  if (!file) return fail("USAGE", "keygen needs a file to write the seed to", "kyp-evaluator keygen evaluator.seed");
  if (existsSync(file)) return fail("SEED_EXISTS", `${file} already exists`, "a key is never overwritten: choose another file");
  const seed = crypto.getRandomValues(new Uint8Array(32));
  writeFileSync(file, `${Buffer.from(seed).toString("base64")}\n`, { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ seedFile: file, publicKey: await publicKeyFromSeed(seed) }));
}

/**
 * The policy `init` writes: one payer, one payee, USDC on Stellar testnet, 5 per payment, a
 * person above 2 and 10 per day. The accounts are placeholders the owner replaces.
 */
const STARTER_POLICY = {
  payers: ["stellar:testnet:REPLACE_WITH_THE_ACCOUNT_THAT_PAYS"],
  rails: [{ protocol: "x402", network: "stellar:testnet" }],
  assets: [{ asset: "stellar:testnet/sep41:CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA", decimals: 7, cap: "50000000", reviewAbove: "20000000", dailyBudget: "100000000" }],
  payees: ["stellar:testnet:REPLACE_WITH_AN_ACCOUNT_IT_MAY_PAY"],
};

/** Creates the two files an evaluator needs, and never overwrites either. */
async function init(folder = "."): Promise<void> {
  const seedFile = join(folder, "evaluator.seed");
  const policyFile = join(folder, "policy.json");
  for (const file of [seedFile, policyFile]) {
    if (existsSync(file)) return fail("FILE_EXISTS", `${file} already exists`, "nothing was written: choose an empty folder, or keep using the files that are there");
  }
  mkdirSync(folder, { recursive: true });
  const seed = crypto.getRandomValues(new Uint8Array(32));
  writeFileSync(seedFile, `${Buffer.from(seed).toString("base64")}\n`, { mode: 0o600, flag: "wx" });
  writeFileSync(policyFile, `${JSON.stringify(STARTER_POLICY, null, 2)}\n`, { flag: "wx" });
  console.log(
    JSON.stringify(
      {
        seedFile,
        policyFile,
        publicKey: await publicKeyFromSeed(seed),
        next: [
          `edit ${policyFile}: the paying account, who it may pay, the cap, the amount above which you want to be asked and the budget of a day`,
          `KYP_EVALUATOR_SEED_FILE=${seedFile} KYP_POLICY_FILE=${policyFile} kyp-evaluator`,
          "give publicKey to whoever verifies the verdicts: the agent's wallet, the store, the facilitator",
        ],
      },
      null,
      2,
    ),
  );
}

function reviews(): ReviewStore {
  const file = process.env.KYP_REVIEWS_FILE;
  if (!file) return fail("CONFIG_MISSING", "set KYP_REVIEWS_FILE", "the file the running evaluator records its holds in");
  return fileReviews(file);
}

function resolve(status: "approved" | "rejected", ref: string | undefined): void {
  if (!ref) return fail("USAGE", "name the review", "kyp-evaluator reviews lists them");
  try {
    console.log(JSON.stringify(decide(reviews(), ref, status)));
  } catch (error) {
    if (!(error instanceof ReviewError)) throw error;
    fail(error.code, error.message, error.hint);
  }
}

function incidents(): IncidentStore {
  const file = process.env.KYP_INCIDENTS_FILE;
  if (!file) return fail("CONFIG_MISSING", "set KYP_INCIDENTS_FILE", "the file the running evaluator records its incidents in");
  return fileIncidents(file);
}

function policyFile(): string {
  const file = process.env.KYP_POLICY_FILE;
  if (!file) return fail("CONFIG_MISSING", "set KYP_POLICY_FILE", "the policy file of the running evaluator");
  return file;
}

/** Replaces the policy file in one step: a reader sees the old text or the new, never half of either. */
function writePolicy(text: string): void {
  const file = policyFile();
  const next = `${file}.${process.pid}.tmp`;
  writeFileSync(next, text);
  renameSync(next, file);
}

/** One of the owner's commands about incidents. A typed error ends the process with its code. */
function owner(run: () => unknown): void {
  try {
    console.log(JSON.stringify(run(), null, 2));
  } catch (error) {
    if (!(error instanceof IncidentError)) throw error;
    fail(error.code, error.message, error.hint);
  }
}

/**
 * Reads the policy file again when its text changed, and keeps the policy in
 * force when the new text is not a policy. The policy object is changed in
 * place: what the evaluator remembers about it stays.
 */
function reloadPolicy(settings: EvaluatorConfig, file: string): void {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return;
  }
  if (text === settings.policyText || text === refused) return;
  try {
    const next = parsePolicy(text);
    if (next.posture && !settings.incidents) throw new Error("the new policy has a posture rule and this evaluator was started without KYP_INCIDENTS_FILE");
    const policy = settings.policy as unknown as Record<string, unknown>;
    for (const key of Object.keys(policy)) delete policy[key];
    Object.assign(policy, next);
    settings.policyText = text;
    settings.log?.({ process: "evaluator-mcp", event: "policy.reloaded" });
  } catch (error) {
    settings.log?.({ process: "evaluator-mcp", event: "policy.reload_refused", message: (error as Error).message });
    // Remembered so the same broken text is not parsed on every request; the policy in force is unchanged.
    refused = text;
  }
}
let refused: string | undefined;

async function config(): Promise<EvaluatorConfig> {
  const seedFile = process.env.KYP_EVALUATOR_SEED_FILE;
  const policyFile = process.env.KYP_POLICY_FILE;
  if (!seedFile || !policyFile) return fail("CONFIG_MISSING", "set KYP_EVALUATOR_SEED_FILE and KYP_POLICY_FILE", "kyp-evaluator init creates both");
  let seed: Buffer;
  let policyText: string;
  try {
    seed = Buffer.from(readFileSync(seedFile, "utf8").trim(), "base64");
    policyText = readFileSync(policyFile, "utf8");
  } catch (error) {
    return fail("CONFIG_UNREADABLE", (error as Error).message, "check both file paths");
  }
  if (seed.length !== 32) return fail("SEED_INVALID", "the seed file does not hold a 32 byte seed", "create it with keygen");
  const verifier = process.env.KYP_STELLAR_ED25519_VERIFIER;
  const rpcUrl = process.env.KYP_STELLAR_RPC_URL;
  if ((verifier === undefined) !== (rpcUrl === undefined)) {
    return fail("CONFIG_MISSING", "co-signing needs both KYP_STELLAR_ED25519_VERIFIER and KYP_STELLAR_RPC_URL", "set both, or neither to issue verdicts only");
  }
  const settlementRpc = process.env.KYP_SETTLEMENT_RPC_URL;
  const log = (event: Record<string, unknown>): void => console.error(JSON.stringify(event));
  const webhook = process.env.KYP_HOLD_WEBHOOK_URL;
  if (webhook !== undefined) {
    if (!process.env.KYP_REVIEWS_FILE) return fail("CONFIG_MISSING", "KYP_HOLD_WEBHOOK_URL needs KYP_REVIEWS_FILE", "holds are only recorded, and announced, with a reviews file");
    if (!URL.canParse(webhook) || !/^https?:$/.test(new URL(webhook).protocol)) return fail("CONFIG_INVALID", "KYP_HOLD_WEBHOOK_URL must be an http or https address", "for example https://hooks.example/kyp");
  }
  try {
    if (parsePolicy(policyText).posture && !process.env.KYP_INCIDENTS_FILE) {
      return fail("CONFIG_MISSING", "the policy has a posture rule: set KYP_INCIDENTS_FILE", "the file incidents are kept in, so that a stop survives a restart and the owner can resume the payer");
    }
  } catch (error) {
    return fail("POLICY_INVALID", (error as Error).message, "see policy.example.json");
  }
  const ledgers = rpcUrl ? new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") }) : undefined;
  try {
    return {
      ...(process.env.KYP_REVIEWS_FILE && { reviews: fileReviews(process.env.KYP_REVIEWS_FILE) }),
      ...(process.env.KYP_SPENDING_FILE && { spending: fileSpending(process.env.KYP_SPENDING_FILE) }),
      ...(settlementRpc && {
        settlement: {
          probe: stellarSettlementProbe({ rpcUrl: settlementRpc }),
          allowances: process.env.KYP_SPENDING_FILE ? fileAllowances(`${process.env.KYP_SPENDING_FILE}.allowances.json`) : memoryAllowances(),
        },
      }),
      ...(webhook && { onHold: holdWebhook(webhook, { ...(process.env.KYP_HOLD_WEBHOOK_SECRET && { secret: process.env.KYP_HOLD_WEBHOOK_SECRET }), log }) }),
      ...(process.env.KYP_INCIDENTS_FILE && { incidents: fileIncidents(process.env.KYP_INCIDENTS_FILE) }),
      ...(webhook && process.env.KYP_INCIDENTS_FILE && { onIncident: incidentWebhook(webhook, { ...(process.env.KYP_HOLD_WEBHOOK_SECRET && { secret: process.env.KYP_HOLD_WEBHOOK_SECRET }), log }) }),
      ...(verifier && ledgers && { stellar: { ed25519Verifier: verifier, latestLedger: async () => (await ledgers.getLatestLedger()).sequence } }),
      policy: parsePolicy(policyText),
      policyText,
      seed,
      key: await publicKeyFromSeed(seed),
      id: process.env.KYP_EVALUATOR_ID ?? "urn:kyp:evaluator:local",
      // stdout belongs to the protocol under stdio: logs go to stderr.
      log,
    };
  } catch (error) {
    return fail("POLICY_INVALID", (error as Error).message, "see policy.example.json");
  }
}

const [command, argument] = process.argv.slice(2);
if (command === "init") {
  await init(argument);
} else if (command === "--help" || command === "-h" || command === "help") {
  console.log("kyp-evaluator init [folder] | keygen <seed file> | reviews | approve <ref> | reject <ref> | incidents | confirm <id> | dismiss <id> | accept <id> | resume <payer> | export <payer> | --stdio | (no command: serve MCP over HTTP)\nhttps://github.com/NovaCorpAI/kyp-protocol/tree/main/apps/evaluator-mcp");
} else if (command !== undefined && !["keygen", "reviews", "approve", "reject", "incidents", "confirm", "dismiss", "accept", "resume", "export", "--stdio"].includes(command)) {
  fail("USAGE", `unknown command ${command}`, "kyp-evaluator --help");
} else if (command === "keygen") {
  await keygen(argument);
} else if (command === "reviews") {
  console.log(JSON.stringify(reviews().list().filter((r) => r.status === "pending"), null, 2));
} else if (command === "approve") {
  resolve("approved", argument);
} else if (command === "reject") {
  resolve("rejected", argument);
} else if (command === "incidents") {
  owner(() => incidentReport(incidents(), readFileSync(policyFile(), "utf8")));
} else if (command === "confirm" || command === "dismiss") {
  if (!argument) fail("USAGE", "name the incident", "kyp-evaluator incidents lists them");
  owner(() => label(incidents(), argument!, command === "confirm" ? "confirmed" : "dismissed"));
} else if (command === "accept") {
  if (!argument) fail("USAGE", "name the incident", "kyp-evaluator incidents lists them, each with its proposal");
  owner(() => {
    const done = accept(incidents(), argument!, readFileSync(policyFile(), "utf8"));
    writePolicy(done.policyText);
    return { applied: done.proposal, incident: done.incident.id, policyFile: policyFile() };
  });
} else if (command === "resume") {
  if (!argument) fail("USAGE", "name the payer", "kyp-evaluator incidents lists each payer and its posture");
  if (!parsePolicy(readFileSync(policyFile(), "utf8")).payers.includes(argument!)) fail("PAYER_NOT_SERVED", "the policy does not name that payer", "kyp-evaluator incidents lists the payers");
  owner(() => resume(incidents(), argument!));
} else if (command === "export") {
  if (!argument) fail("USAGE", "name the payer", "kyp-evaluator incidents lists each payer and its posture");
  const seedFile = process.env.KYP_EVALUATOR_SEED_FILE;
  if (!seedFile) fail("CONFIG_MISSING", "set KYP_EVALUATOR_SEED_FILE", "the report is signed with the key that signs the verdicts");
  let seed: Buffer;
  try {
    seed = Buffer.from(readFileSync(seedFile!, "utf8").trim(), "base64");
  } catch (error) {
    fail("CONFIG_UNREADABLE", (error as Error).message, "check the seed file path");
  }
  if (seed!.length !== 32) fail("SEED_INVALID", "the seed file does not hold a 32 byte seed", "create it with keygen");
  try {
    const signer = { seed: seed!, key: await publicKeyFromSeed(seed!), id: process.env.KYP_EVALUATOR_ID ?? "urn:kyp:evaluator:local" };
    console.log(JSON.stringify(await incidentExport(incidents(), readFileSync(policyFile(), "utf8"), argument!, signer), null, 2));
  } catch (error) {
    if (!(error instanceof ReportError)) throw error;
    fail(error.code, error.message, error.hint);
  }
} else if (command === "--stdio") {
  await createEvaluatorServer(await config()).connect(new StdioServerTransport());
} else {
  const settings = await config();
  const host = process.env.KYP_MCP_HOST ?? "127.0.0.1";
  const port = Number(process.env.KYP_MCP_PORT ?? 4810);
  let perMinute = 0;
  try {
    perMinute = parseRateLimit(process.env.KYP_RATE_LIMIT);
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    fail("CONFIG_INVALID", error.message, error.hint);
  }
  const limiter = perMinute > 0 ? rateLimiter(perMinute) : undefined;
  if (process.env.KYP_OWNER_PORT !== undefined) {
    const ownerPort = Number(process.env.KYP_OWNER_PORT);
    if (!settings.reviews) fail("CONFIG_MISSING", "KYP_OWNER_PORT needs KYP_REVIEWS_FILE", "the page shows the holds that file records");
    if (!Number.isInteger(ownerPort) || ownerPort < 1 || ownerPort > 65535 || ownerPort === port) fail("CONFIG_INVALID", "KYP_OWNER_PORT must be a port of its own", "for example 4811");
    const token = newOwnerToken();
    // Loopback always, whatever KYP_MCP_HOST says: the owner's page is never exposed with the tool.
    const kept = settings.incidents && { incidents: { store: settings.incidents, policyText: () => readFileSync(policyFile(), "utf8"), writePolicy } };
    createServer(ownerConsole(settings.reviews!, { token, ...(settings.log && { log: settings.log }), ...kept })).listen(ownerPort, "127.0.0.1", () => {
      // The address carries the owner's token: whoever reads this line can approve.
      console.error(JSON.stringify({ process: "evaluator-mcp", event: "owner.listening", url: `http://127.0.0.1:${ownerPort}/#${token}` }));
    });
  }
  createServer(async (req, res) => {
    // Before anything else is read or parsed: a client over its limit costs this process one lookup.
    const taken = limiter?.take(req.socket.remoteAddress ?? "unknown");
    if (taken && !taken.allowed) {
      // Reported once per client and burst, not once per refused request.
      if (taken.first) console.error(JSON.stringify({ process: "evaluator-mcp", event: "rate_limited", client: req.socket.remoteAddress ?? "unknown", perMinute }));
      req.resume();
      res
        .writeHead(429, { "content-type": "application/json", "retry-after": String(taken.retryAfterSeconds) })
        .end(JSON.stringify({ code: "RATE_LIMITED", message: `more than ${perMinute} requests a minute from this address`, hint: `wait ${taken.retryAfterSeconds} s and ask again; no verdict was issued for this request` }));
      return;
    }
    if (req.url !== "/mcp") {
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ code: "NOT_FOUND", message: "the MCP endpoint is /mcp", hint: "POST to /mcp" }));
      return;
    }
    // Stateless (no session id generator): every request gets its own server and transport.
    const transport = new StreamableHTTPServerTransport();
    res.on("close", () => void transport.close());
    try {
      reloadPolicy(settings, policyFile());
      await createEvaluatorServer(settings).connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      console.error(JSON.stringify({ process: "evaluator-mcp", event: "error", message: (error as Error).message }));
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ code: "EVALUATOR_ERROR", message: "the request could not be served", hint: "try again" }));
    }
  }).listen(port, host, () => {
    console.error(JSON.stringify({ process: "evaluator-mcp", event: "listening", url: `http://${host}:${port}/mcp`, evaluatorKey: settings.key, requestsPerMinute: perMinute === 0 ? "unlimited" : perMinute }));
  });
}
