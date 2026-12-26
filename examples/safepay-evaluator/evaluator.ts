/**
 * A KYP evaluator at level 2 that asks SafePay.
 *
 * The owner's own list and cap decide first (level 0). What passes is put to SafePay Check,
 * which verifies the merchant on the live web and reviews whether the payment serves the task
 * the agent was given. SafePay's signed answer becomes the verdict's `payee.verify` and
 * `intent.match`. The agent, the store and the account then check this verdict like any other.
 *
 *   KYP_EVALUATOR_SEED_FILE=evaluator.seed KYP_PAYER=stellar:testnet:G... \
 *   KYP_VENDORS_FILE=vendors.json SAFEPAY_AGENT_KEY_FILE=safepay.key node evaluator.ts
 *
 * `vendors.json` is the owner's list: `[{ "account": "stellar:testnet:G...", "name": "...", "url": "https://..." }]`.
 * The SafePay agent key comes from https://safepay.agentposhq.com/connect and is read from a
 * file, never from the command line. Run this on a machine the agent does not control (spec 9).
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { publicKeyFromSeed } from "kyp-protocol";
import { z } from "zod";
import { decide, type EvaluatorConfig, type Vendor } from "./decide.ts";

/** SafePay's published Ed25519 key (https://safepay.agentposhq.com/.well-known/safepay-seal-keys.json), read 2026-12-26. */
const SAFEPAY_KEY = "2jTIlyXHYzxrsyTBTbKxdIaHQeOviyXq4Q5Bqvybpd8";

const fail = (code: string, message: string, hint: string): never => {
  console.error(JSON.stringify({ code, message, hint }));
  process.exit(1);
};
const env = process.env;
const need = (name: string, hint: string): string => env[name] ?? fail("CONFIG_MISSING", `${name} is not set`, hint);
const read = (name: string, hint: string): string => {
  try {
    return readFileSync(need(name, hint), "utf8").trim();
  } catch {
    return fail("CONFIG_UNREADABLE", `the file named by ${name} cannot be read`, hint);
  }
};

const seed = new Uint8Array(Buffer.from(read("KYP_EVALUATOR_SEED_FILE", "npx kyp-evaluator keygen evaluator.seed"), "base64"));
if (seed.length !== 32) fail("SEED_INVALID", "the seed file does not hold 32 bytes in base64", "npx kyp-evaluator keygen evaluator.seed");
let vendors: Vendor[] = [];
try {
  vendors = z.array(z.object({ account: z.string().min(1), name: z.string().min(1), url: z.string().url().optional() })).parse(JSON.parse(read("KYP_VENDORS_FILE", "a JSON list of { account, name, url }"))) as Vendor[];
} catch {
  fail("VENDORS_INVALID", "KYP_VENDORS_FILE is not a list of { account, name, url }", 'for example [{ "account": "stellar:testnet:G...", "name": "Coffee Supplies", "url": "https://coffee.example" }]');
}
const port = Number(env.PORT ?? "4821");
const config: EvaluatorConfig = {
  payer: need("KYP_PAYER", "the CAIP-10 account this evaluator answers for"),
  vendors,
  maxPerPayment: BigInt(env.KYP_MAX_PER_PAYMENT ?? "50000000"),
  currency: env.SAFEPAY_CURRENCY ?? "USDC",
  network: env.SAFEPAY_NETWORK ?? "stellar",
  seed,
  key: await publicKeyFromSeed(seed),
  id: env.KYP_EVALUATOR_ID ?? `http://127.0.0.1:${port}`,
  safepay: {
    url: env.SAFEPAY_URL ?? "https://safepay.agentposhq.com/mcp",
    agentKey: read("SAFEPAY_AGENT_KEY_FILE", "a file holding the agent key from https://safepay.agentposhq.com/connect"),
    trustedKey: env.SAFEPAY_TRUSTED_KEY ?? SAFEPAY_KEY,
  },
};

const asked = {
  payer: z.string(),
  payee: z.string(),
  amount: z.object({ value: z.string().regex(/^(0|[1-9][0-9]*)$/), asset: z.string(), decimals: z.number().int().min(0) }),
  rail: z.object({ protocol: z.string(), network: z.string() }),
  context: z.string().optional(),
};

function server(): McpServer {
  const mcp = new McpServer({ name: "kyp-safepay-evaluator", version: "0.0.1" });
  mcp.registerTool(
    "kyp_check_payment",
    { title: "KYP: check a payment before making it", description: "Returns a signed KYP verdict: allow, hold or block. Say in `context` what the payment is for. Never moves money.", inputSchema: asked, annotations: { readOnlyHint: true } },
    async (payment) => {
      const out = await decide(payment, config);
      if (!out.ok) return { isError: true, content: [{ type: "text", text: JSON.stringify(out.error) }] };
      const result = { decision: out.verdict.body.decision, verdict: out.verdict, ...(out.verdict.body.hold && { review: out.verdict.body.hold.ref }) };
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
  // Public values only. Neither the seed nor the SafePay agent key is ever printed.
  console.error(JSON.stringify({ process: "kyp-safepay-evaluator", event: "listening", url: `http://127.0.0.1:${port}/mcp`, evaluatorKey: config.key, safepay: config.safepay.url }));
});
