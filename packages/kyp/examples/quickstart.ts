import { newVerdictId, publicKeyFromSeed, signVerdict, verifyVerdict, type VerdictBody } from "kyp-protocol";

// The evaluator's side: a throwaway key for this example. A real one lives where the agent cannot reach it.
const seed = crypto.getRandomValues(new Uint8Array(32));
const key = await publicKeyFromSeed(seed);
const now = new Date();
const body: VerdictBody = {
  v: "kyp-verdict-0",
  id: newVerdictId(),
  issuedAt: now.toISOString(),
  expiresAt: new Date(now.getTime() + 5 * 60_000).toISOString(),
  decision: "allow",
  level: 0,
  checks: [{ type: "policy.limits", result: "pass" }],
  evaluator: { id: "https://evaluator.example", alg: "ed25519", key },
  payer: "stellar:testnet:CPAYER",
  payee: { account: "stellar:testnet:GPAYEE" },
  amount: { value: "10000000", asset: "stellar:testnet/sep41:CUSDC", decimals: 7 },
  rail: { protocol: "x402", network: "stellar:testnet" },
  policyHash: "0".repeat(64),
};
const verdict = await signVerdict(body, seed);

// The relying party's side: the payment actually presented, and the keys it trusts.
const payment = { payer: body.payer, payee: "stellar:testnet:GPAYEE", amount: body.amount, rail: body.rail };
const good = await verifyVerdict(verdict, { trustedKeys: [key], payment });
console.log("same payment:", good.ok ? good.decision : good.error.code);

const more = { ...payment, amount: { ...body.amount, value: "90000000" } };
const bad = await verifyVerdict(verdict, { trustedKeys: [key], payment: more });
console.log("larger amount:", bad.ok ? bad.decision : bad.error.code);
