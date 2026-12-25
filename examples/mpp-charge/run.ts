/**
 * KYP on a second rail: the Machine Payments Protocol, Stellar charge method,
 * on testnet. An agent buys from a seller over MPP. Before it signs, it asks
 * the owner's evaluator; the seller broadcasts nothing without that verdict.
 *
 *   pnpm demo:mpp
 *
 * Three processes: the evaluator (the owner's), the seller, and this one (the
 * agent). Every balance printed is read from the ledger.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import "../testnet-probe/waiting.ts";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { Mppx } from "mppx/client";
import { Receipt } from "mppx";
import * as stellar from "@stellar/mpp/charge/client";
import { createKypClient } from "kyp-agent";
import { KYP_VERDICT_HEADER, KypPaymentRefused, encodeVerdictHeader, kypMppClient, mppPayment, type StellarChargeRequest } from "kyp-mpp";
import { stellarSettlementProbe } from "../../apps/evaluator-mcp/src/settlement.ts";
import { NETWORK, PORTS, PRICES, URLS, USDC_DECIMALS, USDC_SAC, here, setup, short, units, usdcBalance } from "./net.ts";

const line = (who: string, text: string): void => console.log(`${who.padEnd(9)} ${text}`);
const results: { name: string; expected: string; got: string; ok: boolean }[] = [];
const check = (name: string, expected: string, got: string, ok: boolean): void => {
  results.push({ name, expected, got, ok });
  line(ok ? "  ok" : "  FAILED", `${name}: ${got}${ok ? "" : ` (expected ${expected})`}`);
};

const RPC_URL = "https://soroban-testnet.stellar.org";
const startedAt = new Date();
line("setup", "testnet accounts (created and funded on the first run)");
const state = await setup();
const payer = Keypair.fromSecret(state.payer);
const seller = Keypair.fromSecret(state.seller).publicKey();
line("agent", `pays from ${short(payer.publicKey())}`);
line("seller", `is paid at ${short(seller)}`);

// The owner's side: a key the agent never sees, and the policy it signs for.
const evaluatorKeys = Keypair.random();
const trustedKey = Buffer.from(evaluatorKeys.rawPublicKey()).toString("base64");
const seedFile = here("./.evaluator.seed");
const policyFile = here("./.state.policy.json");
const reviewsFile = here("./.state.reviews.json");
writeFileSync(seedFile, `${Buffer.from(evaluatorKeys.rawSecretKey()).toString("base64")}\n`, { mode: 0o600 });
writeFileSync(reviewsFile, "[]\n", { mode: 0o600 });
writeFileSync(
  policyFile,
  JSON.stringify(
    {
      payers: [`${NETWORK}:${payer.publicKey()}`],
      rails: [{ protocol: "mpp", network: NETWORK }],
      assets: [{ asset: `${NETWORK}/sep41:${USDC_SAC}`, decimals: USDC_DECIMALS, cap: units("5").toString(), reviewAbove: units("2").toString(), dailyBudget: units("6").toString() }],
      payees: [`${NETWORK}:${seller}`],
    },
    null,
    2,
  ),
);
line("owner", "policy: this seller only, USDC, 5 per payment at most, a person decides above 2, and above 6 in one day");

const evaluatorMain = here("../../apps/evaluator-mcp/src/main.ts");
const children: ChildProcess[] = [];
const run = (file: string, env: Record<string, string>): ChildProcess => {
  const child = spawn(process.execPath, [file], { env: { ...process.env, NODE_NO_WARNINGS: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  if (process.env.KYP_DEMO_VERBOSE) for (const s of [child.stdout, child.stderr]) s?.setEncoding("utf8").on("data", (chunk: string) => process.stderr.write(chunk));
  children.push(child);
  return child;
};
const waitFor = async (url: string, name: string): Promise<void> => {
  for (let i = 0; i < 160; i++) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error(`${name} did not start at ${url}`);
};
const owner = (decision: "approve" | "reject", ref: string): void => {
  const done = spawnSync(process.execPath, [evaluatorMain, decision, ref], { env: { ...process.env, KYP_REVIEWS_FILE: reviewsFile, NODE_NO_WARNINGS: "1" }, encoding: "utf8" });
  if (done.status !== 0) throw new Error(`the owner's ${decision} failed: ${done.stderr.trim()}`);
};

let failed = false;
try {
  const evaluator = run(evaluatorMain, { KYP_EVALUATOR_SEED_FILE: seedFile, KYP_POLICY_FILE: policyFile, KYP_REVIEWS_FILE: reviewsFile, KYP_MCP_PORT: String(PORTS.evaluator) });
  run(here("seller.ts"), { SELLER_ADDRESS: seller, KYP_TRUSTED_KEYS: trustedKey, MPP_SECRET_KEY: randomBytes(32).toString("base64"), PORT: String(PORTS.seller) });
  await waitFor(`http://127.0.0.1:${PORTS.evaluator}/`, "evaluator");
  await waitFor(`${URLS.seller}/`, "seller");

  const kyp = createKypClient({ evaluatorUrl: URLS.evaluator, trustedKeys: [trustedKey] });
  const method = (): ReturnType<typeof stellar.charge> => stellar.charge({ keypair: payer, mode: "pull" });

  /** The agent's MPP client. It differs from a plain one by the spread on the last line. */
  const reviews = new Map<string, string>();
  const sent: string[] = [];
  const agent = Mppx.create({
    polyfill: false,
    methods: [method()],
    ...kypMppClient({
      kyp,
      payer: payer.publicKey(),
      decimals: USDC_DECIMALS,
      context: "research for the weekly market summary",
      reviewFor: (payment) => reviews.get(payment.amount.value),
      // Only so the demo can show a replay later: it keeps the verdict headers that went out.
      fetch: (input, init) => {
        const verdict = new Headers(init?.headers).get(KYP_VERDICT_HEADER);
        if (verdict) sent.push(verdict);
        return fetch(input, init);
      },
    }),
  });
  /** A client with no KYP at all, and one that attaches whatever verdict header it is told to. */
  const plain = Mppx.create({ polyfill: false, methods: [method()] });
  const withHeader = (header: string) =>
    Mppx.create({
      polyfill: false,
      methods: [method()],
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set(KYP_VERDICT_HEADER, header);
        return fetch(input, { ...init, headers });
      },
    });

  type Outcome = { kind: "paid"; hash: string } | { kind: "held" | "blocked"; code: string; review?: string } | { kind: "refused"; status: number; code: string };
  const buy = async (client: { fetch: typeof fetch }, item: keyof typeof PRICES): Promise<Outcome> => {
    try {
      const response = await client.fetch(`${URLS.seller}/${item}`);
      if (response.ok) return { kind: "paid", hash: Receipt.fromResponse(response).reference };
      const body = (await response.json().catch(() => ({}))) as { code?: string };
      return { kind: "refused", status: response.status, code: body.code ?? "UNKNOWN" };
    } catch (error) {
      if (error instanceof KypPaymentRefused) return { kind: error.decision === "hold" ? "held" : "blocked", code: error.code, ...(error.review !== undefined && { review: error.review }) };
      throw error;
    }
  };
  const show = (o: Outcome): string => (o.kind === "paid" ? `PAID, transaction ${o.hash}` : o.kind === "refused" ? `REFUSED by the seller, ${o.status} ${o.code}` : `${o.kind.toUpperCase()} ${o.code}`);
  let balance = await usdcBalance(seller);
  /** How much the seller's balance moved since the last look, read from the ledger. */
  const moved = async (): Promise<bigint> => {
    const now = await usdcBalance(seller);
    const delta = now - balance;
    balance = now;
    return delta;
  };

  console.log("\n1. Within the policy: the report, 1 USDC");
  const report = await buy(agent, "report");
  check("the evaluator allows, the agent signs, the seller settles", "paid", show(report), report.kind === "paid");
  const first = await moved();
  check("the seller received exactly 1 USDC on the ledger", units(PRICES.report).toString(), String(first), first === units(PRICES.report));

  console.log("\n2. Above the review threshold: the dataset, 3 USDC");
  const held = await buy(agent, "dataset");
  check("held for the owner, nothing signed", "held", show(held), held.kind === "held" && held.code === "ABOVE_REVIEW_THRESHOLD" && Boolean(held.review));
  const whileHeld = await moved();
  check("no money moved", "0", String(whileHeld), whileHeld === 0n);
  if (held.kind === "held" && held.review) {
    owner("approve", held.review);
    line("owner", `approve ${held.review}`);
    reviews.set(units(PRICES.dataset).toString(), held.review);
  }
  const released = await buy(agent, "dataset");
  check("after the owner approves, the same purchase settles", "paid", show(released), released.kind === "paid");
  const afterApproval = await moved();
  check("the seller received exactly 3 USDC on the ledger", units(PRICES.dataset).toString(), String(afterApproval), afterApproval === units(PRICES.dataset));

  console.log("\n3. Above the cap: the archive, 8 USDC");
  const blocked = await buy(agent, "archive");
  check("blocked, nothing signed", "blocked", show(blocked), blocked.kind === "blocked" && blocked.code === "ABOVE_PAYMENT_CAP");

  console.log("\n4. Paying around KYP");
  const around = await buy(plain, "report");
  check("a signed payment with no verdict is refused before MPP sees it", "403 KYP_VERDICT_MISSING", show(around), around.kind === "refused" && around.status === 403 && around.code === "KYP_VERDICT_MISSING");
  const replay = await buy(withHeader(sent[0] ?? ""), "report");
  check("the verdict of purchase 1, sent again, pays nothing", "403 KYP_REPLAYED", show(replay), replay.kind === "refused" && replay.status === 403 && replay.code === "KYP_REPLAYED");
  // A real verdict, for 1 USDC, attached to a payment of 1.5 USDC.
  const request: StellarChargeRequest = { amount: units(PRICES.report).toString(), currency: USDC_SAC, recipient: seller, methodDetails: { network: NETWORK } };
  const small = await kyp.check(mppPayment({ payer: payer.publicKey(), request, decimals: USDC_DECIMALS }));
  const stretched = small.decision === "allow" ? await buy(withHeader(encodeVerdictHeader(small.verdict)), "notes") : ({ kind: "refused", status: 0, code: `no verdict to try with: ${small.decision}` } as const);
  check("a verdict for 1 USDC does not pay 1.5 USDC", "403 KYP_PAYMENT_MISMATCH", show(stretched), stretched.kind === "refused" && stretched.status === 403 && stretched.code === "KYP_PAYMENT_MISMATCH");
  const untouched = await moved();
  check("no money moved in any of the three", "0", String(untouched), untouched === 0n);

  console.log("\n5. The day's budget: the notes, 1.5 USDC");
  // The evaluator allowed 5 USDC today: purchases 1 and 2, and the 1 USDC verdict of scene 4, which counts although it never paid.
  line("owner", "above 6 USDC in one day the owner decides, and the evaluator has allowed 5 today");
  const overBudget = await buy(agent, "notes");
  check("1.5 more would pass the day's budget: held for the owner, nothing signed", "held", show(overBudget), overBudget.kind === "held" && overBudget.code === "ABOVE_DAILY_BUDGET" && Boolean(overBudget.review));
  if (overBudget.kind === "held" && overBudget.review) {
    owner("reject", overBudget.review);
    line("owner", `reject ${overBudget.review}`);
    reviews.set(units(PRICES.notes).toString(), overBudget.review);
  }
  const refusedByOwner = await buy(agent, "notes");
  check("the owner says no: blocked", "blocked", show(refusedByOwner), refusedByOwner.kind === "blocked" && refusedByOwner.code === "REVIEW_REJECTED");
  const afterBudget = await moved();
  check("no money moved", "0", String(afterBudget), afterBudget === 0n);

  console.log("\n6. What was allowed and never paid");
  // The evaluator can give back to the day's budget what it allowed and nobody paid: once a verdict has expired, it asks the ledger.
  const probe = stellarSettlementProbe({ rpcUrl: RPC_URL });
  const allowance = { payer: `${NETWORK}:${payer.publicKey()}`, payee: `${NETWORK}:${seller}`, asset: `${NETWORK}/sep41:${USDC_SAC}`, amount: units(PRICES.report).toString(), day: startedAt.toISOString().slice(0, 10), issuedAt: startedAt.toISOString(), expiresAt: new Date().toISOString() };
  const paidFor = await probe({ ...allowance, verdict: "purchase 1" }, new Set());
  check("the ledger shows the transfer that paid purchase 1", "a transfer", paidFor ? `transfer ${paidFor}` : "none", paidFor !== undefined);
  // The 1 USDC verdict of scene 4 never paid: the only 1 USDC transfer is the one purchase 1 already claimed.
  const neverPaid = await probe({ ...allowance, verdict: "scene 4" }, new Set(paidFor ? [paidFor] : []));
  check("it shows none for the 1 USDC verdict of scene 4: that amount goes back to the day once the verdict expires", "none", neverPaid ?? "none", neverPaid === undefined);

  console.log("\n7. The evaluator is down");
  evaluator.kill();
  await new Promise((r) => setTimeout(r, 500));
  const down = await buy(agent, "report");
  check("no evaluator, no payment", "blocked", show(down), down.kind === "blocked" && down.code === "EVALUATOR_UNREACHABLE");
  const still = await moved();
  check("no money moved", "0", String(still), still === 0n);
} catch (error) {
  failed = true;
  console.error(String(error instanceof Error ? (error.stack ?? error.message) : error).replace(/S[A-Z2-7]{55}/g, "[secret]"));
} finally {
  children.forEach((c) => c.kill());
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed} of ${results.length} checks passed`);
if (process.env.KYP_DEMO_REPORT) writeFileSync(process.env.KYP_DEMO_REPORT, JSON.stringify(results, null, 2));
process.exit(failed || passed !== results.length ? 1 : 0);
