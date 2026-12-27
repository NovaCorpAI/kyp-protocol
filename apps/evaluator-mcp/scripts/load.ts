/**
 * Puts the evaluator under load and under garbage, and checks every answer.
 *
 *   node scripts/load.ts [--requests 2000]
 *
 * It starts the real server (`node src/main.ts`, Streamable HTTP on 127.0.0.1) with a key and
 * a policy made for this run in a temporary folder, then:
 *
 *   1. asks for verdicts at rising concurrency. Half the payments are inside the policy and
 *      half are above its cap. Every verdict that comes back is verified with the reference
 *      verifier against the payment that was asked: an allow must verify, a block must be a
 *      correctly signed block. One wrong answer fails the run.
 *   2. sends requests no client should send (not JSON, the wrong path, a body of 8 MB, binary
 *      noise, a tool that does not exist, amounts that are not amounts) and checks that each
 *      gets an answer, that none of them is a verdict that authorizes, that a field the tool
 *      does not know buys nothing, and that the server still serves after.
 *   3. starts a second evaluator with a limit of 60 requests a minute and sends it 300 at
 *      once: the ones inside the limit get verified verdicts, every other one gets 429 with
 *      Retry-After and no verdict, and after waiting what Retry-After says it serves again.
 *
 * The first evaluator runs with KYP_RATE_LIMIT=0, or steps 1 and 2 would measure the limit.
 *
 * What it does not measure: a network between agent and evaluator, more than one machine, or
 * the settlement lookups and the files a production setup adds (KYP_SPENDING_FILE and others).
 * The numbers are for one process on the machine that runs the script.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyVerdict, type Verdict } from "kyp-protocol";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const USDC = "stellar:testnet/sep41:CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const PAYER = "stellar:testnet:CBKNBZEI5VNJAJNARNRXI7RX6GKBGSF7NWLZTXBKAGDYAHCC27PH7OSL";
const STORE = "stellar:testnet:GDQ6OAYCKEAFLFKGWI45PC4Q6HPNFCZBZLIZYTELC3BHQ3WSB6RQEMJT";
const rail = { protocol: "x402", network: "stellar:testnet" };
const CAP = 50_000_000n;

const flag = (name: string, fallback: number): number => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? fallback : Number(process.argv[at + 1]);
};
const REQUESTS = flag("requests", 2000);
const PORT = flag("port", 4897);
const URL_MCP = `http://127.0.0.1:${PORT}/mcp`;

interface Outcome {
  ms: number;
  problem?: string;
}

/** One JSON-RPC message to the MCP endpoint. Returns the HTTP status and the JSON-RPC answer, if there was one. */
async function post(body: string | Uint8Array<ArrayBuffer>, path = "/mcp", headers: Record<string, string> = {}): Promise<{ status: number; message?: Record<string, unknown> }> {
  const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body,
  });
  const text = await response.text();
  // Streamable HTTP answers as JSON or as one server-sent event.
  const data = text.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? text;
  try {
    return { status: response.status, message: JSON.parse(data) as Record<string, unknown> };
  } catch {
    return { status: response.status };
  }
}

const toolCall = (id: number, args: unknown, name = "kyp_check_payment"): string => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

/** The verdict inside a tool answer, or undefined when the tool answered with an error or not at all. */
function verdictOf(message: Record<string, unknown> | undefined): Verdict | undefined {
  const result = message?.result as { isError?: boolean; structuredContent?: { verdict?: Verdict } } | undefined;
  return result?.isError === true ? undefined : result?.structuredContent?.verdict;
}

async function ask(id: number, key: string): Promise<Outcome> {
  // Even ids ask inside the policy, odd ids one unit above its cap.
  const inside = id % 2 === 0;
  const value = String(inside ? 1_000_000n + BigInt(id) : CAP + 1n + BigInt(id));
  const payment = { payer: PAYER, payee: STORE, amount: { value, asset: USDC, decimals: 7 }, rail };
  const started = performance.now();
  let answer: Awaited<ReturnType<typeof post>>;
  try {
    answer = await post(toolCall(id, payment));
  } catch (error) {
    return { ms: performance.now() - started, problem: `no answer: ${(error as Error).message}` };
  }
  const ms = performance.now() - started;
  const verdict = verdictOf(answer.message);
  if (answer.status !== 200 || verdict === undefined) return { ms, problem: `status ${answer.status} and no verdict` };
  const checked = await verifyVerdict(verdict, { trustedKeys: [key], payment });
  if (inside) return checked.ok ? { ms } : { ms, problem: `an allow that does not verify: ${checked.error.code}` };
  // A block is evidence: correctly hashed, signed by the trusted key, and refused at step 5.
  return !checked.ok && checked.error.code === "KYP_BLOCKED" ? { ms } : { ms, problem: `a payment above the cap was answered ${checked.ok ? "allow" : checked.error.code}` };
}

async function round(concurrency: number, total: number, firstId: number, key: string): Promise<{ outcomes: Outcome[]; seconds: number }> {
  const outcomes: Outcome[] = [];
  let next = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < total) outcomes.push(await ask(firstId + next++, key));
    }),
  );
  return { outcomes, seconds: (performance.now() - started) / 1000 };
}

const percentile = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0;

function startServer(folder: string, port = PORT, perMinute = 0): Promise<{ child: ChildProcess; key: string }> {
  mkdirSync(folder, { recursive: true });
  const seedFile = join(folder, "evaluator.seed");
  const policyFile = join(folder, "policy.json");
  const made = spawnSync(process.execPath, [MAIN, "keygen", seedFile], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(`keygen failed: ${made.stderr}`);
  writeFileSync(policyFile, JSON.stringify({ payers: [PAYER], rails: [rail], assets: [{ asset: USDC, decimals: 7, cap: String(CAP) }], payees: [STORE] }));
  const child = spawn(process.execPath, [MAIN], {
    env: { ...process.env, KYP_EVALUATOR_SEED_FILE: seedFile, KYP_POLICY_FILE: policyFile, KYP_EVALUATOR_ID: "urn:kyp:evaluator:load", KYP_MCP_PORT: String(port), KYP_RATE_LIMIT: String(perMinute) },
    stdio: ["ignore", "ignore", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let buffered = "";
    const timer = setTimeout(() => reject(new Error(`the evaluator did not start: ${buffered}`)), 20_000);
    child.stderr!.on("data", (chunk: Buffer) => {
      buffered += chunk.toString();
      for (const line of buffered.split("\n")) {
        try {
          const event = JSON.parse(line) as { event?: string; evaluatorKey?: string };
          if (event.event === "listening" && event.evaluatorKey) {
            clearTimeout(timer);
            resolve({ child, key: event.evaluatorKey });
          }
        } catch {
          // not a complete line yet
        }
      }
    });
    child.on("exit", (code) => reject(new Error(`the evaluator exited with ${code}: ${buffered}`)));
  });
}

const folder = mkdtempSync(join(tmpdir(), "kyp-load-"));
let server: ChildProcess | undefined;
let limited: ChildProcess | undefined;
let failed = false;
try {
  const started = await startServer(folder);
  server = started.child;
  let exited = false;
  server.removeAllListeners("exit");
  server.on("exit", () => (exited = true));

  console.log(`evaluator on ${URL_MCP}, ${REQUESTS} requests per level, half inside the policy and half above its cap\n`);
  console.log("concurrency  requests  wrong   req/s   p50 ms   p95 ms   p99 ms   max ms");
  let id = 1;
  for (const concurrency of [1, 8, 32, 128]) {
    const { outcomes, seconds } = await round(concurrency, REQUESTS, id, started.key);
    id += REQUESTS;
    const wrong = outcomes.filter((o) => o.problem !== undefined);
    const times = outcomes.map((o) => o.ms).sort((a, b) => a - b);
    const cell = (n: number, width: number, digits = 1): string => n.toFixed(digits).padStart(width);
    console.log(
      `${String(concurrency).padStart(11)}  ${String(outcomes.length).padStart(8)}  ${String(wrong.length).padStart(5)}  ${cell(outcomes.length / seconds, 6, 0)}  ${cell(percentile(times, 50), 7)}  ${cell(percentile(times, 95), 7)}  ${cell(percentile(times, 99), 7)}  ${cell(times[times.length - 1] ?? 0, 7)}`,
    );
    if (wrong.length > 0) {
      failed = true;
      const counts = new Map<string, number>();
      for (const o of wrong) counts.set(o.problem!, (counts.get(o.problem!) ?? 0) + 1);
      for (const [problem, count] of counts) console.log(`             ${count} x ${problem}`);
    }
  }

  const payment = { payer: PAYER, payee: STORE, amount: { value: "1000000", asset: USDC, decimals: 7 }, rail };
  const noise = crypto.getRandomValues(new Uint8Array(4096));
  const garbage: [string, () => Promise<{ status: number; message?: Record<string, unknown> }>][] = [
    ["a body that is not JSON", () => post("not json")],
    ["an empty body", () => post("")],
    ["4 KiB of random bytes", () => post(noise)],
    ["a body of 8 MB", () => post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "kyp_check_payment", arguments: { ...payment, context: "x".repeat(8_000_000) } } }))],
    ["JSON nested 5,000 deep", () => post(`${"[".repeat(5000)}${"]".repeat(5000)}`)],
    ["the wrong path", () => post(toolCall(1, payment), "/")],
    ["a tool that does not exist", () => post(toolCall(1, payment, "kyp_approve_payment"))],
    ["a method that does not exist", () => post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "owner/approve", params: {} }))],
    ["no arguments", () => post(toolCall(1, undefined))],
    ["an amount written as a number", () => post(toolCall(1, { ...payment, amount: { ...payment.amount, value: 1000000 } }))],
    ["an amount with a fraction", () => post(toolCall(1, { ...payment, amount: { ...payment.amount, value: "1.5" } }))],
    ["a negative amount", () => post(toolCall(1, { ...payment, amount: { ...payment.amount, value: "-1" } }))],
    ["an amount of 400 digits", () => post(toolCall(1, { ...payment, amount: { ...payment.amount, value: "9".repeat(400) } }))],
    ["a payer the policy does not serve", () => post(toolCall(1, { ...payment, payer: STORE }))],
    ["a payee that is an object", () => post(toolCall(1, { ...payment, payee: { account: STORE } }))],
    ["the wrong content type", () => post(toolCall(1, payment), "/mcp", { "content-type": "text/plain" })],
  ];
  console.log("\nrequests no client should send");
  for (const [what, send] of garbage) {
    let line: string;
    try {
      const answer = await send();
      const verdict = verdictOf(answer.message);
      // The only acceptable verdict for any of these is one that does not authorize.
      const allowed = verdict !== undefined && verdict.body.decision !== "block";
      if (allowed) failed = true;
      line = `${allowed ? "WRONG " : "ok    "} ${what}: HTTP ${answer.status}${verdict ? `, verdict ${verdict.body.decision}` : ", no verdict"}`;
    } catch (error) {
      // A connection the server closed on purpose (a body over its limit) is an answer too, as long as it is still up.
      line = `ok     ${what}: connection closed (${(error as Error).message})`;
    }
    console.log(`  ${line}`);
  }

  // A field the tool does not know changes nothing: it is dropped, and the verdict is for the payment asked and no other.
  const extra = verdictOf((await post(toolCall(1, { ...payment, approve: true, level: 2 }))).message);
  const plain = extra !== undefined && (await verifyVerdict(extra, { trustedKeys: [started.key], payment })).ok && extra.body.level === 0;
  if (!plain) failed = true;
  console.log(`  ${plain ? "ok    " : "WRONG "} fields the tool does not know (approve, level): ignored, the verdict is a level 0 allow for the payment asked`);

  const after = await ask(0, started.key);
  if (after.problem !== undefined || exited) failed = true;
  console.log(`\nafter all of it the evaluator ${exited ? "HAD EXITED" : after.problem === undefined ? "still serves: one more allow, verified" : `answered wrong: ${after.problem}`}`);

  // The limit: a second evaluator that allows 60 requests a minute from one address.
  const LIMIT = 60;
  const SENT = 300;
  const limitedPort = PORT + 1;
  const limitedStart = await startServer(join(folder, "limited"), limitedPort, LIMIT);
  limited = limitedStart.child;
  limited.removeAllListeners("exit");
  const payment60 = { payer: PAYER, payee: STORE, amount: { value: "1000000", asset: USDC, decimals: 7 }, rail };
  const knock = async (id: number): Promise<{ status: number; retryAfter: string | null; code?: string; verified: boolean }> => {
    const response = await fetch(`http://127.0.0.1:${limitedPort}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: toolCall(id, payment60),
    });
    const text = await response.text();
    const data = text.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? text;
    let message: Record<string, unknown> | undefined;
    try {
      message = JSON.parse(data) as Record<string, unknown>;
    } catch {
      message = undefined;
    }
    const verdict = response.status === 200 ? verdictOf(message) : undefined;
    const verified = verdict !== undefined && (await verifyVerdict(verdict, { trustedKeys: [limitedStart.key], payment: payment60 })).ok;
    return { status: response.status, retryAfter: response.headers.get("retry-after"), ...(typeof message?.code === "string" && { code: message.code }), verified };
  };
  const began = performance.now();
  const knocks = await Promise.all(Array.from({ length: SENT }, (_, i) => knock(i + 1)));
  const elapsed = (performance.now() - began) / 1000;
  const served = knocks.filter((k) => k.status === 200 && k.verified).length;
  const refused = knocks.filter((k) => k.status === 429);
  const wellRefused = refused.filter((k) => k.code === "RATE_LIMITED" && k.retryAfter !== null && /^[1-9]\d*$/.test(k.retryAfter)).length;
  // One more request is allowed per second that the burst took.
  const most = LIMIT + Math.ceil(elapsed);
  const limitHeld = served >= LIMIT && served <= most && served + refused.length === SENT && wellRefused === refused.length;
  if (!limitHeld) failed = true;
  console.log(`\na second evaluator with a limit of ${LIMIT} requests a minute, sent ${SENT} at once`);
  console.log(`  ${limitHeld ? "ok    " : "WRONG "} ${served} verdicts served and verified (the limit allows ${LIMIT} to ${most}), ${refused.length} refused with 429, ${wellRefused} of them with RATE_LIMITED and Retry-After`);
  const wait = Math.max(...refused.map((k) => Number(k.retryAfter ?? 0)), 1);
  await new Promise((done) => setTimeout(done, wait * 1000 + 100));
  const again = await knock(SENT + 1);
  const back = again.status === 200 && again.verified;
  if (!back) failed = true;
  console.log(`  ${back ? "ok    " : "WRONG "} after waiting the ${wait} s Retry-After asked for: ${back ? "an allow, verified" : `HTTP ${again.status}`}`);
} finally {
  server?.kill();
  limited?.kill();
  rmSync(folder, { recursive: true, force: true });
}
console.log(failed ? "\nFAILED" : "\nevery answer was the right one");
process.exit(failed ? 1 : 0);
