/**
 * Asks a running KYP evaluator about three payments and "pays" only the one it allows.
 *
 *   node quickstart.ts <evaluator url> <evaluator public key> <payer> <payee>
 *
 * The payer and the payee are the two accounts of the evaluator's policy.json
 * (CAIP-10, for example stellar:testnet:G...). No money moves: `pay` prints.
 */
import { createKypClient, payWithKyp, x402Payment } from "kyp-agent";

const [evaluatorUrl, evaluatorKey, payer, payee] = process.argv.slice(2);
if (!evaluatorUrl || !evaluatorKey || !payer || !payee) {
  console.error("usage: node quickstart.ts <evaluator url> <evaluator public key> <payer> <payee>");
  process.exit(1);
}

const kyp = createKypClient({ evaluatorUrl, trustedKeys: [evaluatorKey] });
const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"; // testnet USDC contract

for (const [label, amount] of [["1 USDC", "10000000"], ["3 USDC", "30000000"], ["8 USDC", "80000000"]] as const) {
  // What a store asks for in its x402 answer: one entry of `accepts`.
  const accepted = { scheme: "exact", network: "stellar:testnet", asset: USDC, amount, payTo: payee.split(":").pop()! };
  const payment = x402Payment({ payer, accepted, decimals: 7, context: "quickstart" });
  const result = await payWithKyp(kyp, payment, ({ verdict }) => `would pay now, attaching verdict ${verdict.hash.slice(0, 12)}`);
  if (result.outcome === "paid") console.log(`${label}: allow, ${result.result}`);
  else console.log(`${label}: ${result.outcome} ${result.code}`);
}
