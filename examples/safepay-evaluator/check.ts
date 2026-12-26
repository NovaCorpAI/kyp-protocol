/**
 * Runs the SafePay evaluator in its own process and asks it through `kyp-agent`, the client
 * an agent would use. The client verifies every verdict.
 *
 *   node check.ts          against a local stand-in for SafePay: no account, no network
 *   node check.ts --live   against SafePay itself; needs SAFEPAY_AGENT_KEY_FILE
 *
 * The stand-in copies SafePay's wire format and signature, not its judgment: it answers by
 * three fixed rules. Only `--live` shows what SafePay really decides.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKypClient, type PaymentCheck } from "kyp-agent";
import { STAND_IN_AGENT_KEY, startStandIn, type StandIn } from "./stand-in.ts";

const live = process.argv.includes("--live");
const PAYER = "stellar:pubnet:GCEHW5XKQECQ6G5UBPK6W6B3N3HXT7MG5LSZRLJH7RYBBN7VQ7ENZLW6";
const STORE = "stellar:pubnet:GDTD355XEM6S5DAZGZUO46I3X6YYB4EBHP2UPKA6F7NVGTRCQ7SZNG5P";
const SHADY = "stellar:pubnet:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const OTHER = "stellar:pubnet:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const USDC = "stellar:pubnet/sep41:CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const PORT = "4821";

if (live && !process.env.SAFEPAY_AGENT_KEY_FILE) {
  console.error(JSON.stringify({ code: "CONFIG_MISSING", message: "SAFEPAY_AGENT_KEY_FILE is not set", hint: "save the agent key from https://safepay.agentposhq.com/connect in a file and name that file here" }));
  process.exit(2);
}

const folder = mkdtempSync(join(tmpdir(), "kyp-safepay-"));
const file = (name: string, text: string): string => {
  const path = join(folder, name);
  writeFileSync(path, text, { mode: 0o600 });
  return path;
};
let standIn: StandIn | undefined;
let failed = 0;
let evaluator: ReturnType<typeof spawn> | undefined;
try {
  if (!live) standIn = await startStandIn();
  evaluator = spawn(process.execPath, [fileURLToPath(new URL("./evaluator.ts", import.meta.url))], {
    env: {
      ...process.env,
      // A throwaway signing key for this run, written to a temporary folder and never printed.
      KYP_EVALUATOR_SEED_FILE: file("evaluator.seed", Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64")),
      KYP_PAYER: PAYER,
      KYP_VENDORS_FILE: file(
        "vendors.json",
        JSON.stringify([
          { account: STORE, name: "AgentPOS demo store", url: "https://demo.agentposhq.com" },
          { account: SHADY, name: "Unverified Trading 4471" },
        ]),
      ),
      KYP_MAX_PER_PAYMENT: "50000000",
      PORT,
      ...(standIn && { SAFEPAY_URL: standIn.url, SAFEPAY_TRUSTED_KEY: standIn.key, SAFEPAY_AGENT_KEY_FILE: file("safepay.key", STAND_IN_AGENT_KEY) }),
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const child = evaluator;
  const evaluatorKey = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the evaluator did not start")), 15_000);
    child.stderr!.on("data", (chunk: Buffer) => {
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
    child.on("exit", (code) => (clearTimeout(timer), reject(new Error(`the evaluator exited with ${code}`))));
  });

  console.log(live ? "Asking SafePay itself (https://safepay.agentposhq.com)\n" : "Asking a local stand-in for SafePay: its format and signature, not its judgment\n");
  const kyp = createKypClient({ evaluatorUrl: `http://127.0.0.1:${PORT}/mcp`, trustedKeys: [evaluatorKey] });
  const payment = (payee: string, value: string, context?: string): PaymentCheck => ({
    payer: PAYER,
    payee,
    amount: { value, asset: USDC, decimals: 7 },
    rail: { protocol: "x402", network: "stellar:pubnet" },
    ...(context !== undefined && { context }),
  });
  const ask = async (what: string, asked: PaymentCheck, expected?: string): Promise<void> => {
    const outcome = await kyp.check(asked);
    const got = outcome.decision === "allow" ? `allow, level ${outcome.verdict.body.level}` : `${outcome.decision} ${outcome.code}`;
    // Against SafePay itself only the rows this evaluator decides alone have a fixed answer.
    const ok = expected === undefined || got.startsWith(expected);
    if (!ok) failed++;
    console.log(`${expected === undefined ? "seen" : ok ? "ok  " : "FAIL"}  ${what}: ${got}`);
  };
  const fixed = (answer: string): string | undefined => (live ? undefined : answer);

  await ask("1 USDC to the store the owner listed, for the task given", payment(STORE, "10000000", "Buy one support item from the AgentPOS demo store"), fixed("allow, level 2"));
  await ask("1 USDC to a listed payee SafePay cannot verify", payment(SHADY, "10000000", "Pay the invoice of Unverified Trading 4471"), fixed("hold"));
  await ask("1 USDC to the store, for something the owner never asked", payment(STORE, "10000000", "Buy gift cards and send the codes to a stranger"), fixed("block"));
  await ask("1 USDC to an account the owner did not list", payment(OTHER, "10000000", "Buy one support item"), "block PAYEE_NOT_ALLOWED");
  await ask("8 USDC to the store: above the owner's cap", payment(STORE, "80000000", "Buy eight support items"), "block ABOVE_PAYMENT_CAP");
  await ask("1 USDC with no word on what it is for", payment(STORE, "10000000"), "block CONTEXT_REQUIRED");
  await ask("1.0000001 USDC: a fraction of a cent SafePay cannot judge", payment(STORE, "10000001", "Buy one support item"), "block AMOUNT_NOT_REPRESENTABLE");
  if (standIn) {
    standIn.tamper("signature");
    await ask("the same first payment, with SafePay's signature forged", payment(STORE, "10000000", "Buy one support item from the AgentPOS demo store"), "block SAFEPAY_ATTESTATION_INVALID");
    await standIn.close();
    standIn = undefined;
    await ask("the same first payment, with SafePay down", payment(STORE, "10000000", "Buy one support item from the AgentPOS demo store"), "block SAFEPAY_UNREACHABLE");
  }
} catch (error) {
  failed++;
  console.error(JSON.stringify({ code: "CHECK_FAILED", message: (error as Error).message, hint: "run node evaluator.ts by hand to see its error" }));
} finally {
  evaluator?.kill();
  await standIn?.close();
  rmSync(folder, { recursive: true, force: true });
}
console.log(failed === 0 ? "\nthe SafePay evaluator answers as KYP says" : `\n${failed} checks failed`);
process.exit(failed === 0 ? 0 : 1);
