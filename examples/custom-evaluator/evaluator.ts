/**
 * A KYP evaluator in one file, with a rule of its own: a daily budget.
 *
 * An evaluator is any process that answers the MCP tool `kyp_check_payment` with a signed
 * verdict. What it checks is its own business; what it must get right is the envelope:
 * the verdict names the exact payer, payee, amount and rail it was asked about, expires
 * soon, and is signed with a key the agent cannot reach.
 *
 *   KYP_EVALUATOR_SEED_FILE=evaluator.seed KYP_PAYER=stellar:testnet:G... KYP_PAYEES=stellar:testnet:G... node evaluator.ts
 *
 * Create the seed file with `npx kyp-evaluator keygen evaluator.seed`. Run this on a machine
 * the agent does not control (spec 9).
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { newVerdictId, publicKeyFromSeed, sha256Hex, signVerdict, type Check, type VerdictBody } from "kyp-protocol";
import { z } from "zod";

const fail = (code: string, message: string, hint: string): never => {
  console.error(JSON.stringify({ code, message, hint }));
  process.exit(1);
};
const env = process.env;
if (!env.KYP_EVALUATOR_SEED_FILE) fail("SEED_MISSING", "KYP_EVALUATOR_SEED_FILE is not set", "npx kyp-evaluator keygen evaluator.seed");
if (!env.KYP_PAYER) fail("PAYER_MISSING", "KYP_PAYER is not set", "the CAIP-10 account this evaluator answers for");

const seed = new Uint8Array(Buffer.from(readFileSync(env.KYP_EVALUATOR_SEED_FILE!, "utf8").trim(), "base64"));
const key = await publicKeyFromSeed(seed);
const PAYER = env.KYP_PAYER!;
const PAYEES = (env.KYP_PAYEES ?? "").split(",").map((p) => p.trim()).filter((p) => p !== "");
/** Integer units of the asset's smallest unit, per UTC day. Never a fraction. */
const DAILY_BUDGET = BigInt(env.KYP_DAILY_BUDGET ?? "50000000");
const port = Number(env.PORT ?? "4811");

// The policy this evaluator applies, hashed into every verdict so a change of policy is visible.
const policyHash = await sha256Hex(JSON.stringify({ payer: PAYER, payees: PAYEES, dailyBudget: String(DAILY_BUDGET) }));

/** What was allowed today. In memory: a real evaluator keeps this where a restart does not erase it. */
const spent = new Map<string, bigint>();
const today = (): string => new Date().toISOString().slice(0, 10);

const asked = {
  payer: z.string(),
  payee: z.string(),
  amount: z.object({ value: z.string().regex(/^(0|[1-9][0-9]*)$/), asset: z.string(), decimals: z.number().int().min(0) }),
  rail: z.object({ protocol: z.string(), network: z.string() }),
  context: z.string().optional(),
};

function server(): McpServer {
  const mcp = new McpServer({ name: "custom-evaluator", version: "0.0.1" });
  mcp.registerTool(
    "kyp_check_payment",
    { title: "KYP: check a payment before making it", description: "Returns a signed KYP verdict: allow or block. Never moves money.", inputSchema: asked, annotations: { readOnlyHint: true } },
    async (payment) => {
      // No verdict at all for an account this evaluator does not answer for: the agent treats that as a block.
      if (payment.payer !== PAYER) {
        return { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "PAYER_NOT_SERVED", message: "this evaluator does not answer for that account", hint: "ask the evaluator of the paying account" }) }] };
      }
      const value = BigInt(payment.amount.value);
      const already = spent.get(today()) ?? 0n;
      const checks: Check[] = [
        PAYEES.includes(payment.payee) ? { type: "policy.payee", result: "pass" } : { type: "policy.payee", result: "fail", code: "PAYEE_NOT_ALLOWED" },
        already + value <= DAILY_BUDGET ? { type: "policy.limits", result: "pass" } : { type: "policy.limits", result: "fail", code: "ABOVE_DAILY_BUDGET" },
      ];
      const decision = checks.every((c) => c.result === "pass") ? "allow" : "block";
      const now = new Date();
      const body: VerdictBody = {
        v: "kyp-verdict-0",
        id: newVerdictId(),
        issuedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 5 * 60_000).toISOString(),
        decision,
        level: 0,
        checks,
        evaluator: { id: env.KYP_EVALUATOR_ID ?? `http://127.0.0.1:${port}`, alg: "ed25519", key },
        // Exactly what was asked: a relying party refuses a verdict for any other payment.
        payer: payment.payer,
        payee: { account: payment.payee },
        amount: payment.amount,
        rail: payment.rail,
        policyHash,
        // No offerHash: this evaluator does not read offers. Setting it needs an `offer.match` check
        // that really compares the payment with the offer (spec 4.8).
      };
      const verdict = await signVerdict(body, seed);
      if (decision === "allow") spent.set(today(), already + value);
      const result = { decision, verdict };
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    },
  );
  return mcp;
}

createServer(async (req, res) => {
  if (req.url !== "/mcp") {
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ code: "NOT_FOUND", message: "the MCP endpoint is /mcp", hint: "POST to /mcp" }));
    return;
  }
  const transport = new StreamableHTTPServerTransport();
  res.on("close", () => void transport.close());
  await server().connect(transport);
  await transport.handleRequest(req, res);
}).listen(port, "127.0.0.1", () => {
  // The public key only. The seed is never printed.
  console.error(JSON.stringify({ process: "custom-evaluator", event: "listening", url: `http://127.0.0.1:${port}/mcp`, evaluatorKey: key }));
});
