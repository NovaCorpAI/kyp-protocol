/**
 * KYP in front of a buyer it did not write: the AgentPOS buyer
 * (`@agentpos/mcp-buyer` from npm, unmodified) shops at AgentPOS stores
 * (`@agentpos/site` from npm, unmodified) on Stellar testnet. The only thing
 * added is the fetch its payments go out through, `kypX402Fetch`.
 *
 *   pnpm demo:agentpos
 *
 * The buyer has a mandate of its own, kept in the buyer's process. The owner's
 * evaluator runs somewhere else and holds a narrower policy. Every balance
 * printed is read from the ledger.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import "../testnet-probe/waiting.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { createBuyerFetch, createLocalKeypairSigner } from "@agentpos/core";
import { BuyerService, SpendingLog, profileSchema, type PayFetchFactory } from "@agentpos/mcp-buyer";
import { createKypClient, KypPaymentRefused, kypX402Fetch } from "kyp-agent";
import { NETWORK, PORTS, URLS, USDC_DECIMALS, USDC_SAC, here, setup, short, units, usdcBalance } from "./net.ts";

const line = (who: string, text: string): void => console.log(`${who.padEnd(9)} ${text}`);
const results: { name: string; expected: string; got: string; ok: boolean }[] = [];
const check = (name: string, expected: string, got: string, ok: boolean): void => {
  results.push({ name, expected, got, ok });
  line(ok ? "  ok" : "  FAILED", `${name}: ${got}${ok ? "" : ` (expected ${expected})`}`);
};

line("setup", "testnet accounts (created and funded on the first run)");
const state = await setup();
const buyerKeys = Keypair.fromSecret(state.buyer);
const store = Keypair.fromSecret(state.store).publicKey();
const otherStore = Keypair.fromSecret(state.otherStore).publicKey();
line("buyer", `the AgentPOS buyer pays from ${short(buyerKeys.publicKey())}`);
line("store", `Demo Coffee Store is paid at ${short(store)}`);
line("store", `Bargain Coffee is paid at ${short(otherStore)}`);

// The buyer's own files stay inside this folder, never in the home directory.
const home = here("./.agentpos");
rmSync(home, { recursive: true, force: true });
mkdirSync(home, { recursive: true });
process.env.AGENTPOS_HOME = home;

// The owner's side: a key the buyer never sees, and the policy it signs for.
const evaluatorKeys = Keypair.random();
const trustedKey = Buffer.from(evaluatorKeys.rawPublicKey()).toString("base64");
const seedFile = here("./.evaluator.seed");
const policyFile = here("./.state.policy.json");
const reviewsFile = here("./.state.reviews.json");
const incidentsFile = here("./.state.incidents.json");
writeFileSync(seedFile, `${Buffer.from(evaluatorKeys.rawSecretKey()).toString("base64")}\n`, { mode: 0o600 });
writeFileSync(reviewsFile, "[]\n", { mode: 0o600 });
rmSync(incidentsFile, { force: true });
const payerId = `${NETWORK}:${buyerKeys.publicKey()}`;
writeFileSync(
  policyFile,
  JSON.stringify(
    {
      payers: [payerId],
      rails: [{ protocol: "x402", network: NETWORK }],
      assets: [{ asset: `${NETWORK}/sep41:${USDC_SAC}`, decimals: USDC_DECIMALS, cap: units("5").toString(), reviewAbove: units("2").toString() }],
      payees: [`${NETWORK}:${store}`],
      posture: { watchAfter: 2, stopAfter: 4, windowMinutes: 60 },
    },
    null,
    2,
  ),
);
line("mandate", "in the buyer's process: 10 USDC per payment, 50 a day, any store");
line("owner", "in the evaluator: Demo Coffee Store only, 5 USDC per payment, a person decides above 2, watched after 2 stopped payments");

const evaluatorMain = here("../../apps/evaluator-mcp/src/main.ts");
const ownerEnv = { KYP_REVIEWS_FILE: reviewsFile, KYP_INCIDENTS_FILE: incidentsFile, KYP_POLICY_FILE: policyFile };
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
/** The owner's commands, run where the buyer cannot reach. */
const owner = (...args: string[]): string => {
  const done = spawnSync(process.execPath, [evaluatorMain, ...args], { env: { ...process.env, ...ownerEnv, NODE_NO_WARNINGS: "1" }, encoding: "utf8" });
  if (done.status !== 0) throw new Error(`the owner's ${args[0]} failed: ${done.stderr.trim()}`);
  return done.stdout;
};

let failed = false;
try {
  const evaluator = run(evaluatorMain, { KYP_EVALUATOR_SEED_FILE: seedFile, ...ownerEnv, KYP_MCP_PORT: String(PORTS.evaluator) });
  run(here("facilitator.ts"), { FEE_PAYER_SECRET: state.feePayer, PORT: String(PORTS.facilitator) });
  await waitFor(`http://127.0.0.1:${PORTS.evaluator}/`, "evaluator");
  await waitFor(`${URLS.facilitator}/supported`, "facilitator");
  run(here("store.ts"), { STORE_URL: URLS.store, STORE_NAME: "Demo Coffee Store", STORE_PAY_TO: store, FACILITATOR_URL: URLS.facilitator, PORT: String(PORTS.store) });
  run(here("store.ts"), { STORE_URL: URLS.otherStore, STORE_NAME: "Bargain Coffee", STORE_PAY_TO: otherStore, FACILITATOR_URL: URLS.facilitator, PORT: String(PORTS.otherStore) });
  await waitFor(`${URLS.store}/agentpos/catalog`, "store");
  await waitFor(`${URLS.otherStore}/agentpos/catalog`, "the other store");

  // KYP: one client for the owner's evaluator, and the fetch the buyer's payments leave through.
  const kyp = createKypClient({ evaluatorUrl: URLS.evaluator, trustedKeys: [trustedKey] });
  let through: typeof globalThis.fetch = globalThis.fetch;
  const guarded = kypX402Fetch({ kyp, payer: buyerKeys.publicKey(), decimals: USDC_DECIMALS, context: "coffee for the office", fetch: (input, init) => through(input, init) });
  const payFetchFactory: PayFetchFactory = (core, signer, limits, extensions, fetchImpl) => {
    through = fetchImpl ?? globalThis.fetch;
    return createBuyerFetch(core, signer, limits, extensions, guarded);
  };

  // The AgentPOS buyer, as published. Its mandate is wider than the owner's policy on purpose.
  const profile = profileSchema.parse({
    name: "kyp-demo",
    network: "testnet",
    keyFile: "kyp-demo",
    address: buyerKeys.publicKey(),
    mandate: { maxPerTx: "10", maxTotal: "50", period: "day", allowedSellers: "any" },
    sites: [URLS.store, URLS.otherStore],
    createdAt: new Date().toISOString(),
  });
  const buyer = new BuyerService({
    profile,
    signer: createLocalKeypairSigner(state.buyer, "testnet"),
    spendingLog: new SpendingLog(here("./.agentpos/spending.jsonl")),
    payFetchFactory,
  });

  type Outcome = { kind: "paid"; hash: string; order: string } | { kind: "held" | "blocked"; code: string; review?: string } | { kind: "error"; code: string };
  const buy = async (site: string, itemId: string): Promise<Outcome> => {
    try {
      // Asking for a cart moves no money, so it is safe to ask twice when the connection to the store dropped.
      const cart = await buyer.createCart(site, [{ itemId, quantity: 1 }]).catch(() => buyer.createCart(site, [{ itemId, quantity: 1 }]));
      const bought = await buyer.buy(site, cart.cartId);
      return { kind: "paid", hash: bought.receipt.txHash, order: bought.orderId };
    } catch (error) {
      // The refusal may arrive wrapped by the x402 client: look down the chain of causes.
      for (let e: unknown = error; e instanceof Error; e = e.cause) {
        if (e instanceof KypPaymentRefused) return { kind: e.decision === "hold" ? "held" : "blocked", code: e.code, ...(e.review !== undefined && { review: e.review }) };
      }
      const cause = (error as Error).cause;
      return { kind: "error", code: `${(error as { code?: string }).code ?? "UNKNOWN"}: ${(error as Error).message}${cause instanceof Error ? ` (${cause.message})` : ""}` };
    }
  };
  const show = (o: Outcome): string => (o.kind === "paid" ? `PAID, transaction ${o.hash}, order ${o.order}` : o.kind === "error" ? `ERROR ${o.code}` : `${o.kind.toUpperCase()} ${o.code}`);
  const balances = { store: await usdcBalance(store), other: await usdcBalance(otherStore) };
  /** How much each store's balance moved since the last look, read from the ledger. */
  const moved = async (): Promise<{ store: bigint; other: bigint }> => {
    const now = { store: await usdcBalance(store), other: await usdcBalance(otherStore) };
    const delta = { store: now.store - balances.store, other: now.other - balances.other };
    Object.assign(balances, now);
    return delta;
  };
  const nothingMoved = async (name = "no money moved"): Promise<void> => {
    const d = await moved();
    check(name, "0", `${d.store + d.other}`, d.store === 0n && d.other === 0n);
  };

  console.log("\n1. Inside the mandate and the policy: coffee beans, 1 USDC");
  const coffee = await buy(URLS.store, "coffee");
  check("the evaluator allows, the buyer pays, the store creates the order", "paid", show(coffee), coffee.kind === "paid");
  const first = await moved();
  check("the store received exactly 1 USDC on the ledger", units("1").toString(), String(first.store), first.store === units("1"));

  console.log("\n2. The mandate says yes, the owner wants to see it: a grinder, 3 USDC");
  const grinder = await buy(URLS.store, "grinder");
  check("held for the owner, the signed payment never left", "held", show(grinder), grinder.kind === "held" && grinder.code === "ABOVE_REVIEW_THRESHOLD" && Boolean(grinder.review));
  await nothingMoved();
  if (grinder.kind === "held" && grinder.review) {
    owner("approve", grinder.review);
    line("owner", `approve ${grinder.review}`);
  }
  const released = await buy(URLS.store, "grinder");
  check("after the owner approves, the same purchase goes through", "paid", show(released), released.kind === "paid");
  const second = await moved();
  check("the store received exactly 3 USDC on the ledger", units("3").toString(), String(second.store), second.store === units("3"));

  console.log("\n3. The mandate says yes, the policy says no: an espresso machine, 8 USDC");
  const machine = await buy(URLS.store, "machine");
  check("blocked: 8 is under the mandate's 10 and over the owner's 5", "blocked", show(machine), machine.kind === "blocked" && machine.code === "ABOVE_PAYMENT_CAP");
  await nothingMoved();

  console.log("\n4. A store the owner never listed: Bargain Coffee, 1 USDC");
  const bargain = await buy(URLS.otherStore, "coffee");
  check("blocked: the mandate takes any store, the evaluator takes one", "blocked", show(bargain), bargain.kind === "blocked" && bargain.code === "PAYEE_NOT_ALLOWED");
  await nothingMoved("nothing reached Bargain Coffee");

  console.log("\n5. What the evaluator remembers");
  const report = JSON.parse(owner("incidents")) as { incidents?: { code: string }[]; postures?: { payer: string; state: string }[] };
  const codes = (report.incidents ?? []).map((i) => i.code).sort();
  check("it kept both stopped payments, by name", "ABOVE_PAYMENT_CAP, PAYEE_NOT_ALLOWED", codes.join(", "), codes.join() === "ABOVE_PAYMENT_CAP,PAYEE_NOT_ALLOWED");
  const posture = report.postures?.find((p) => p.payer === payerId)?.state ?? "unknown";
  check("two stopped payments in an hour: the buyer is under watch", "watch", posture, posture === "watch");
  const watched = await buy(URLS.store, "coffee");
  check("the same 1 USDC coffee that was allowed in scene 1 now waits for the owner", "held", show(watched), watched.kind === "held" && watched.code === "AGENT_UNDER_WATCH" && Boolean(watched.review));
  await nothingMoved();
  if (watched.kind === "held" && watched.review) {
    owner("approve", watched.review);
    line("owner", `approve ${watched.review}`);
  }
  const afterWatch = await buy(URLS.store, "coffee");
  check("the owner approves it: paid", "paid", show(afterWatch), afterWatch.kind === "paid");
  const third = await moved();
  check("the store received exactly 1 USDC on the ledger", units("1").toString(), String(third.store), third.store === units("1"));

  console.log("\n6. The evaluator is down");
  evaluator.kill();
  await new Promise((r) => setTimeout(r, 500));
  const down = await buy(URLS.store, "coffee");
  check("no evaluator, no payment", "blocked", show(down), down.kind === "blocked" && down.code === "EVALUATOR_UNREACHABLE");
  await nothingMoved();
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
