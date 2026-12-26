/**
 * The same integration against a public AgentPOS store, on the network that
 * store settles on. Two modes:
 *
 *   node public.ts --store https://demo.agentposhq.com --payer G... --dry-run
 *     Asks the store what it charges and the evaluator what it would decide.
 *     Signs nothing, needs no key, moves no money.
 *
 *   KYP_BUYER_SECRET=... KYP_RPC_URL=... node public.ts --store https://demo.agentposhq.com --item <id> --mainnet
 *     Buys one item with the published AgentPOS buyer behind `kypX402Fetch`.
 *     On mainnet this spends real USDC: it needs `--mainnet`, refuses any item
 *     above 5 USDC, and is run by the account's owner, never by an agent.
 *     When the evaluator holds the payment, the script stops and asks the
 *     owner at the keyboard; only the word `approve` lets it through.
 *
 * The evaluator is started here with a fresh key and a policy written for this
 * one run: this payer, this store's wallet, 5 USDC per payment at most, a
 * person above 1.5.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { Horizon, Keypair } from "@stellar/stellar-sdk";
import { createBuyerFetch, createLocalKeypairSigner, resolveConfig } from "@agentpos/core";
import { BuyerService, SpendingLog, profileSchema, type PayFetchFactory } from "@agentpos/mcp-buyer";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { createKypClient, KypPaymentRefused, kypX402Fetch, x402Payment, type X402Requirement } from "kyp-agent";
import { PORTS, USDC_DECIMALS, here, short, units } from "./net.ts";
import { walletSecret } from "./wallet.ts";

/** The most this script will ever pay on mainnet, whatever the store asks. */
const MAINNET_CAP_USDC = "5";
const REVIEW_ABOVE_USDC = "1.5";
const HORIZON = { "stellar:pubnet": "https://horizon.stellar.org", "stellar:testnet": "https://horizon-testnet.stellar.org" } as const;
const USDC_ISSUER = { "stellar:pubnet": "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN", "stellar:testnet": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" } as const;
const EXPLORER = { "stellar:pubnet": "https://stellar.expert/explorer/public/tx/", "stellar:testnet": "https://stellar.expert/explorer/testnet/tx/" } as const;
type Network = keyof typeof HORIZON;

const fail = (code: string, message: string, hint: string): never => {
  console.error(JSON.stringify({ code, message, hint }));
  process.exit(1);
};
const line = (who: string, text: string): void => console.log(`${who.padEnd(9)} ${text}`);

const { values } = parseArgs({ options: { store: { type: "string" }, item: { type: "string" }, payer: { type: "string" }, mainnet: { type: "boolean" }, "dry-run": { type: "boolean" } } });
if (!values.store) fail("USAGE", "name the store", "--store https://demo.agentposhq.com");
const storeUrl = new URL(values.store!).origin;
const dryRun = values["dry-run"] === true;
// The paying key: from the environment, or from the local wallet `node wallet.ts new` made.
const secret = process.env.KYP_BUYER_SECRET || walletSecret();
if (!dryRun && !secret) fail("CONFIG_MISSING", "there is no paying key", "run `node wallet.ts new` and fund that address, or set KYP_BUYER_SECRET in your own shell; never paste a key anywhere else. Or use --dry-run with --payer");
if (dryRun && !values.payer && !secret) fail("USAGE", "name the paying account", "--payer G... (a public address is enough for a dry run)");
const payer = secret && !dryRun ? Keypair.fromSecret(secret).publicKey() : (values.payer ?? Keypair.fromSecret(secret!).publicKey());

interface Item {
  id: string;
  title: string;
  price: { amount: string; minor: string };
}
const catalog = (await (await fetch(`${storeUrl}/agentpos/catalog`)).json()) as { site: { name: string }; payment: { network: string }; items: Item[] };
const network = catalog.payment.network as Network;
if (!(network in HORIZON)) fail("NETWORK_UNSUPPORTED", `the store settles on ${network}`, "this script pays on stellar:testnet or stellar:pubnet");
const mainnet = network === "stellar:pubnet";
if (mainnet && !dryRun && !values.mainnet) fail("MAINNET_NOT_CONFIRMED", "this store settles on mainnet: a purchase spends real USDC", "add --mainnet to confirm, or --dry-run to only ask");
const rpcUrl = process.env.KYP_RPC_URL;
if (mainnet && !dryRun && !rpcUrl) fail("CONFIG_MISSING", "set KYP_RPC_URL", "a Soroban RPC for mainnet, for example https://mainnet.sorobanrpc.com");
line("store", `${catalog.site.name}, ${storeUrl}, settles on ${network}`);
line("buyer", `pays from ${short(payer)}`);

/** What the store asks to be paid for one item: its own 402, read without signing anything. */
async function requirementFor(itemId: string): Promise<X402Requirement> {
  const cart = await fetch(`${storeUrl}/agentpos/cart`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: [{ itemId, quantity: 1 }] }) });
  if (cart.status !== 201) throw new Error(`the store refused the cart for ${itemId}: ${cart.status}`);
  const { checkout } = (await cart.json()) as { checkout: string };
  const unpaid = await fetch(checkout, { method: "POST" });
  const header = unpaid.headers.get("payment-required");
  if (unpaid.status !== 402 || !header) throw new Error(`expected a 402 from the store, got ${unpaid.status}`);
  const accepted = (decodePaymentRequiredHeader(header) as unknown as { accepts: X402Requirement[] }).accepts.find((a) => a.network === network);
  if (!accepted) throw new Error(`the store offers no payment on ${network}`);
  return accepted;
}

const first = catalog.items[0];
if (!first) fail("STORE_EMPTY", "the store lists nothing", "choose another store");
const probe = await requirementFor(first!.id);
line("store", `is paid at ${probe.payTo}, in ${probe.asset}`);

// The owner's side, for this run only.
const evaluatorKeys = Keypair.random();
const trustedKey = Buffer.from(evaluatorKeys.rawPublicKey()).toString("base64");
const dir = here("./.agentpos-public");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
process.env.AGENTPOS_HOME = dir;
const seedFile = `${dir}/evaluator.seed`;
const policyFile = `${dir}/policy.json`;
const reviewsFile = `${dir}/reviews.json`;
writeFileSync(seedFile, `${Buffer.from(evaluatorKeys.rawSecretKey()).toString("base64")}\n`, { mode: 0o600 });
writeFileSync(reviewsFile, "[]\n", { mode: 0o600 });
writeFileSync(
  policyFile,
  JSON.stringify(
    {
      payers: [`${network}:${payer}`],
      rails: [{ protocol: "x402", network }],
      assets: [{ asset: `${network}/sep41:${probe.asset}`, decimals: USDC_DECIMALS, cap: units(MAINNET_CAP_USDC).toString(), reviewAbove: units(REVIEW_ABOVE_USDC).toString() }],
      payees: [`${network}:${probe.payTo}`],
    },
    null,
    2,
  ),
);
line("owner", `policy: this store's wallet only, ${MAINNET_CAP_USDC} USDC per payment at most, a person decides above ${REVIEW_ABOVE_USDC}`);

const children: ChildProcess[] = [];
let code = 0;
try {
  const evaluator = spawn(process.execPath, [here("../../apps/evaluator-mcp/src/main.ts")], {
    env: { ...process.env, NODE_NO_WARNINGS: "1", KYP_BUYER_SECRET: "", KYP_EVALUATOR_SEED_FILE: seedFile, KYP_POLICY_FILE: policyFile, KYP_REVIEWS_FILE: reviewsFile, KYP_MCP_PORT: String(PORTS.evaluator) },
    stdio: "ignore",
  });
  children.push(evaluator);
  for (let i = 0; ; i++) {
    try {
      await fetch(`http://127.0.0.1:${PORTS.evaluator}/`);
      break;
    } catch {
      if (i > 160) throw new Error("the evaluator did not start");
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  const kyp = createKypClient({ evaluatorUrl: `http://127.0.0.1:${PORTS.evaluator}/mcp`, trustedKeys: [trustedKey] });

  console.log("\nWhat the evaluator would decide, item by item (nothing is signed)");
  for (const item of catalog.items) {
    const accepted = await requirementFor(item.id);
    const outcome = await kyp.check(x402Payment({ payer, accepted, decimals: USDC_DECIMALS }));
    line(outcome.decision, `${item.price.amount} USDC, ${item.title} (${item.id})${outcome.decision === "allow" ? "" : `: ${outcome.code}`}`);
  }

  if (dryRun) {
    console.log("\nDry run: no key was used and no payment was made.");
  } else {
    const item = catalog.items.find((i) => i.id === values.item);
    if (!item) fail("USAGE", "name the item to buy", `--item one of: ${catalog.items.map((i) => i.id).join(", ")}`);
    if (BigInt(item!.price.minor) > units(MAINNET_CAP_USDC)) fail("ABOVE_SCRIPT_CAP", `${item!.title} costs ${item!.price.amount} USDC`, `this script never pays more than ${MAINNET_CAP_USDC} USDC`);

    const horizon = new Horizon.Server(HORIZON[network]);
    const usdcOf = async (account: string): Promise<string> => {
      const found = (await horizon.loadAccount(account)).balances.find((b) => "asset_code" in b && b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER[network]);
      return found ? found.balance : "0";
    };
    const before = await usdcOf(probe.payTo);
    // The x402 client simulates the transfer when it signs, before KYP is asked: without the funds that fails as an error, not as a verdict.
    const held = BigInt((await usdcOf(payer)).replace(".", ""));
    if (held < BigInt(item!.price.minor)) fail("INSUFFICIENT_FUNDS", `the paying account holds less than ${item!.price.amount} USDC`, `send it the USDC first: ${payer}`);

    let through: typeof globalThis.fetch = globalThis.fetch;
    const guarded = kypX402Fetch({ kyp, payer, decimals: USDC_DECIMALS, context: `one ${item!.title} from ${catalog.site.name}`, fetch: (input, init) => through(input, init) });
    const payFetchFactory: PayFetchFactory = (core, signer, limits, extensions, fetchImpl) => {
      through = fetchImpl ?? globalThis.fetch;
      return createBuyerFetch(core, signer, limits, extensions, guarded);
    };
    const profileNetwork = mainnet ? "mainnet" : "testnet";
    const buyer = new BuyerService({
      profile: profileSchema.parse({
        name: "kyp-public",
        network: profileNetwork,
        keyFile: "kyp-public",
        address: payer,
        mandate: { maxPerTx: MAINNET_CAP_USDC, maxTotal: MAINNET_CAP_USDC, period: "day", allowedSellers: [new URL(storeUrl).host] },
        sites: [storeUrl],
        createdAt: new Date().toISOString(),
      }),
      signer: createLocalKeypairSigner(secret!, profileNetwork),
      spendingLog: new SpendingLog(`${dir}/spending.jsonl`),
      core: resolveConfig({ network: profileNetwork, allowMainnet: mainnet, ...(rpcUrl && { rpcUrl }) }),
      payFetchFactory,
    });

    console.log(`\nBuying ${item!.title}, ${item!.price.amount} USDC`);
    /** One attempt: a cart, then the purchase. Says how it ended. */
    const attempt = async (): Promise<KypPaymentRefused | undefined> => {
      try {
        const cart = await buyer.createCart(storeUrl, [{ itemId: item!.id, quantity: 1 }]);
        const bought = await buyer.buy(storeUrl, cart.cartId);
        line("paid", `order ${bought.orderId}`);
        line("paid", `${EXPLORER[network]}${bought.receipt.txHash}`);
        return undefined;
      } catch (error) {
        for (let e: unknown = error; e instanceof Error; e = e.cause) if (e instanceof KypPaymentRefused) return e;
        throw error;
      }
    };
    try {
      let refused = await attempt();
      if (refused?.decision === "hold" && refused.review) {
        line("hold", `${refused.code}: the payment was not sent`);
        line("ledger", `the store's USDC balance while held: ${await usdcOf(probe.payTo)}`);
        // The owner, at the keyboard. The agent's process has no way to answer this.
        const ask = createInterface({ input: process.stdin, output: process.stdout });
        const answer = (await ask.question(`owner     ${item!.price.amount} USDC to ${short(probe.payTo)} is held as ${refused.review}. Type approve to let it through, anything else to reject: `)).trim();
        ask.close();
        const word = answer === "approve" ? "approve" : "reject";
        const done = spawnSync(process.execPath, [here("../../apps/evaluator-mcp/src/main.ts"), word, refused.review], { env: { ...process.env, NODE_NO_WARNINGS: "1", KYP_BUYER_SECRET: "", KYP_REVIEWS_FILE: reviewsFile }, encoding: "utf8" });
        if (done.status !== 0) throw new Error(`the owner's ${word} did not go through: ${done.stderr.trim().slice(0, 200)}`);
        line("owner", `${word} ${refused.review}`);
        refused = await attempt();
      }
      if (refused) {
        code = 1;
        line(refused.decision, `${refused.code}: the payment was not sent`);
      }
    } catch (error) {
      code = 1;
      line("error", String((error as Error).message).replace(/S[A-Z2-7]{55}/g, "[secret]"));
    }
    line("ledger", `the store's USDC balance: ${before} before, ${await usdcOf(probe.payTo)} after`);
  }
} catch (error) {
  code = 1;
  console.error(String(error instanceof Error ? error.message : error).replace(/S[A-Z2-7]{55}/g, "[secret]"));
} finally {
  children.forEach((c) => c.kill());
}
process.exit(code);
