/**
 * The catalogs of two stores of Impulsa, bought through KYP on Stellar testnet.
 *
 *   node impulsa.ts
 *
 * Impulsa is a platform of small Chilean stores by the same team as KYP. Two
 * of its stores publish an AgentPOS catalog. This run reads those two live
 * catalogs (read only), stocks two local AgentPOS stores with them, on
 * testnet and with test wallets, and sends the AgentPOS buyer to each with
 * KYP in front. The stores' own wallets and network are not touched: nothing
 * is paid to Impulsa, and no real money moves.
 *
 * What it shows: the item both stores sell costs more than the owner lets the
 * agent spend alone, so the evaluator holds it. At the first store the owner
 * approves and the payment settles; at the second the owner rejects and
 * nothing moves. Every balance printed is read from the ledger.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { here, PORTS, setup, UNITS_PER_USDC, URLS, usdcBalance } from "./net.ts";

const SOURCES = [
  { live: "https://tecnova.agentes.impulsaapp.cl", local: URLS.store, port: PORTS.store, wallet: "store", answer: "approve" },
  { live: "https://dulcenova.agentes.impulsaapp.cl", local: URLS.otherStore, port: PORTS.otherStore, wallet: "otherStore", answer: "reject" },
] as const;

const line = (who: string, text: string): void => console.log(`${who.padEnd(9)} ${text}`);
const results: boolean[] = [];
const check = (name: string, expected: string, got: string, ok: boolean): void => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}      ${name}: expected ${expected}, got ${got}`);
};
const show = (value: bigint): string => `${value / UNITS_PER_USDC}.${String(value % UNITS_PER_USDC).padStart(7, "0")}`;

const children: ChildProcess[] = [];
let code = 0;
try {
  console.log("Reading the two catalogs Impulsa publishes (read only)");
  const dir = mkdtempSync(join(tmpdir(), "kyp-impulsa-"));
  const catalogs = [];
  for (const s of SOURCES) {
    const answer = await fetch(`${s.live}/agentpos/catalog`);
    if (!answer.ok) throw new Error(`${s.live} answered ${answer.status}`);
    const catalog = (await answer.json()) as { site: { name: string }; payment: { network: string }; items: { id: string; title: string; price: { amount: string; minor: string } }[] };
    if (catalog.items.length === 0) throw new Error(`${s.live} publishes no items`);
    const file = join(dir, `${new URL(s.live).hostname}.json`);
    writeFileSync(file, JSON.stringify(catalog));
    catalogs.push({ ...s, catalog, file });
    line("impulsa", `${catalog.site.name}: ${catalog.items.length} item(s), live on ${catalog.payment.network}; here on stellar:testnet`);
  }

  console.log("\nPreparing test accounts on Stellar testnet (the first run takes about a minute)");
  const state = await setup();
  const env = { ...process.env, NODE_NO_WARNINGS: "1" };
  children.push(spawn(process.execPath, [here("./facilitator.ts")], { env: { ...env, FEE_PAYER_SECRET: state.feePayer, PORT: String(PORTS.facilitator) }, stdio: "ignore" }));
  for (const c of catalogs) {
    children.push(spawn(process.execPath, [here("./store.ts")], { env: { ...env, STORE_URL: c.local, STORE_NAME: c.catalog.site.name, STORE_PAY_TO: Keypair.fromSecret(state[c.wallet]).publicKey(), STORE_CATALOG_FILE: c.file, FACILITATOR_URL: URLS.facilitator, PORT: String(c.port) }, stdio: "ignore" }));
  }
  for (const c of catalogs) {
    for (let i = 0; ; i++) {
      try {
        await fetch(`${c.local}/agentpos/catalog`);
        break;
      } catch {
        if (i > 160) throw new Error(`the local copy of ${c.catalog.site.name} did not start`);
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }

  for (const c of catalogs) {
    const item = c.catalog.items[0]!;
    const wallet = Keypair.fromSecret(state[c.wallet]).publicKey();
    const before = await usdcBalance(wallet);
    console.log(`\n${c.catalog.site.name}: the agent buys "${item.title}", ${item.price.amount} USDC, and the owner answers ${c.answer}`);
    const run = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", here("./public.ts"), "--store", c.local, "--item", item.id], { env: { ...env, KYP_BUYER_SECRET: state.buyer }, input: `${c.answer}\n`, encoding: "utf8", timeout: 300_000 });
    const out = `${run.stdout}${run.stderr}`.replace(/S[A-Z2-7]{55}/g, "[secret]");
    for (const l of out.split("\n").filter((l) => /^(hold|owner|paid|block|error|ledger)\s/.test(l))) console.log(l.replace(/ Type approve.*reject: /, "\n"));
    const after = await usdcBalance(wallet);
    const held = /^hold\s+ABOVE_REVIEW_THRESHOLD/m.test(out);
    check("the evaluator held the payment for the owner", "hold ABOVE_REVIEW_THRESHOLD", held ? "hold ABOVE_REVIEW_THRESHOLD" : "no hold", held);
    if (c.answer === "approve") {
      check("after the owner approved, the store was paid the catalog price on the ledger", show(BigInt(item.price.minor)), show(after - before), after - before === BigInt(item.price.minor) && run.status === 0);
    } else {
      check("after the owner rejected, nothing reached the store", show(0n), show(after - before), after === before && run.status !== 0);
    }
  }
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed} of ${results.length} checks passed`);
  if (passed !== results.length) code = 1;
} catch (error) {
  code = 1;
  console.error(String(error instanceof Error ? error.message : error).replace(/S[A-Z2-7]{55}/g, "[secret]"));
} finally {
  children.forEach((c) => c.kill());
}
process.exit(code);
