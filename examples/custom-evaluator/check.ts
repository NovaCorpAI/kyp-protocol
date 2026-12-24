/**
 * Runs the custom evaluator in its own process and asks it four questions through
 * `kyp-agent`, the client an agent would use. The client verifies every verdict: an
 * evaluator that signed the wrong payment, or signed badly, shows up here as a block.
 *
 *   node check.ts
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKypClient, type PaymentCheck } from "kyp-agent";

const PAYER = "stellar:testnet:GDOILLXAEXAMPLEPAYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const STORE = "stellar:testnet:GCGRAIXAEXAMPLESTOREAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER = "stellar:testnet:GATTACKEREXAMPLEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const USDC = "stellar:testnet/sep41:CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const PORT = "4811";

const folder = mkdtempSync(join(tmpdir(), "kyp-custom-"));
const seedFile = join(folder, "evaluator.seed");
// A throwaway key for this run. It is written to a temporary folder and never printed.
writeFileSync(seedFile, Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"), { mode: 0o600 });

const evaluator = spawn(process.execPath, [fileURLToPath(new URL("./evaluator.ts", import.meta.url))], {
  env: { ...process.env, KYP_EVALUATOR_SEED_FILE: seedFile, KYP_PAYER: PAYER, KYP_PAYEES: STORE, KYP_DAILY_BUDGET: "50000000", PORT },
  stdio: ["ignore", "ignore", "pipe"],
});
const stop = (): void => {
  evaluator.kill();
  rmSync(folder, { recursive: true, force: true });
};

let failed = 0;
try {
  const evaluatorKey = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the evaluator did not start")), 15_000);
    evaluator.stderr.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        try {
          const record = JSON.parse(line) as { event?: string; evaluatorKey?: string; message?: string };
          if (record.event === "listening" && record.evaluatorKey) (clearTimeout(timer), resolve(record.evaluatorKey));
          else if (record.message) (clearTimeout(timer), reject(new Error(record.message)));
        } catch {
          // not a log line
        }
      }
    });
    evaluator.on("exit", (code) => (clearTimeout(timer), reject(new Error(`the evaluator exited with ${code}`))));
  });

  const kyp = createKypClient({ evaluatorUrl: `http://127.0.0.1:${PORT}/mcp`, trustedKeys: [evaluatorKey] });
  const payment = (payee: string, value: string, payer = PAYER): PaymentCheck => ({
    payer,
    payee,
    amount: { value, asset: USDC, decimals: 7 },
    rail: { protocol: "x402", network: "stellar:testnet" },
  });
  const expect = async (what: string, asked: PaymentCheck, decision: string, code?: string): Promise<void> => {
    const outcome = await kyp.check(asked);
    const got = outcome.decision === "allow" ? "allow" : `${outcome.decision} ${outcome.code}`;
    const ok = outcome.decision === decision && (code === undefined || (outcome.decision !== "allow" && outcome.code === code));
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"}  ${what}: ${got}`);
  };

  await expect("3 USDC to the store the owner allows", payment(STORE, "30000000"), "allow");
  await expect("1 USDC to an account the owner did not list", payment(OTHER, "10000000"), "block", "PAYEE_NOT_ALLOWED");
  await expect("3 more USDC: 6 of today's 5 USDC budget", payment(STORE, "30000000"), "block", "ABOVE_DAILY_BUDGET");
  await expect("2 USDC: exactly reaches the budget", payment(STORE, "20000000"), "allow");
  await expect("a payment from an account this evaluator does not answer for", payment(STORE, "10000000", OTHER), "block", "PAYER_NOT_SERVED");

  // The same evaluator, asked by a client that trusts another key: its verdicts are worth nothing there.
  const stranger = createKypClient({ evaluatorUrl: `http://127.0.0.1:${PORT}/mcp`, trustedKeys: ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="] });
  const untrusted = await stranger.check(payment(STORE, "1"));
  const ok = untrusted.decision === "block" && untrusted.code === "KYP_UNTRUSTED_EVALUATOR";
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"}  a client that trusts another key: ${untrusted.decision} ${untrusted.decision === "allow" ? "" : untrusted.code}`);
} catch (error) {
  failed++;
  console.error(JSON.stringify({ code: "CHECK_FAILED", message: (error as Error).message, hint: "run node evaluator.ts by hand to see its error" }));
} finally {
  stop();
}
console.log(failed === 0 ? "\nthe custom evaluator answers as KYP says" : `\n${failed} checks failed`);
process.exit(failed === 0 ? 0 : 1);
