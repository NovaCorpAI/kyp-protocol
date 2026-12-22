/**
 * Testnet constants and accounts of the MPP demo. The two accounts are created
 * on the first run and kept in `.state.json`, which is git-ignored: it holds
 * testnet secret keys and nothing else.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";

export const NETWORK = "stellar:testnet";
export const HORIZON_URL = "https://horizon-testnet.stellar.org";
export const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
export const USDC_DECIMALS = 7;
export const UNITS_PER_USDC = 10_000_000n;

export const PORTS = { evaluator: 4051, seller: 4052 } as const;
export const URLS = {
  evaluator: `http://127.0.0.1:${PORTS.evaluator}/mcp`,
  seller: `http://127.0.0.1:${PORTS.seller}`,
} as const;

/** What the seller charges for, in USDC. The owner's policy allows up to 5 and wants a person above 2. */
export const PRICES = { report: "1", notes: "1.5", dataset: "3", archive: "8" } as const;

export const here = (file: string): string => fileURLToPath(new URL(file, import.meta.url));

export interface State {
  /** Testnet secret of the account the agent pays from. */
  payer: string;
  /** Testnet secret of the seller's account. */
  seller: string;
  funded?: boolean;
}

const STATE_FILE = here("./.state.json");
const USDC = new Asset("USDC", USDC_ISSUER);
const horizon = new Horizon.Server(HORIZON_URL);

async function submit(operations: xdr.Operation[], signer: Keypair): Promise<void> {
  const account = await horizon.loadAccount(signer.publicKey());
  const builder = new TransactionBuilder(account, { fee: String(Number(BASE_FEE) * 100), networkPassphrase: Networks.TESTNET });
  for (const operation of operations) builder.addOperation(operation);
  const tx = builder.setTimeout(60).build();
  tx.sign(signer);
  await horizon.submitTransaction(tx);
}

/** Creates and funds the two accounts once. Test USDC is bought with test XLM on the testnet exchange. */
export async function setup(): Promise<State> {
  const state: State = existsSync(STATE_FILE)
    ? (JSON.parse(readFileSync(STATE_FILE, "utf8")) as State)
    : { payer: Keypair.random().secret(), seller: Keypair.random().secret() };
  const save = (): void => writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  const payer = Keypair.fromSecret(state.payer);
  const seller = Keypair.fromSecret(state.seller);
  const buyUsdc = Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "500", destination: payer.publicKey(), destAsset: USDC, destAmount: "20" });
  if (state.funded) {
    // Each run spends 4 test USDC: buy more before the account runs short.
    if ((await usdcBalance(payer.publicKey())) < 5n * UNITS_PER_USDC) await submit([buyUsdc], payer);
    return state;
  }
  save();
  for (const key of [payer, seller]) {
    const funded = await fetch(`https://friendbot.stellar.org?addr=${key.publicKey()}`);
    // 400 means the account exists already, from a run that stopped halfway.
    if (!funded.ok && funded.status !== 400) throw new Error(`friendbot answered ${funded.status}`);
  }
  await submit([Operation.changeTrust({ asset: USDC })], seller);
  await submit(
    [Operation.changeTrust({ asset: USDC }), buyUsdc],
    payer,
  );
  state.funded = true;
  save();
  return state;
}

/** USDC balance of a classic account, in the token's smallest unit. Read from the ledger, never computed. */
export async function usdcBalance(publicKey: string): Promise<bigint> {
  const account = await horizon.loadAccount(publicKey);
  const line = account.balances.find((b) => "asset_code" in b && b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER);
  if (!line) return 0n;
  const [whole = "0", fraction = ""] = line.balance.split(".");
  return BigInt(whole) * UNITS_PER_USDC + BigInt(fraction.padEnd(USDC_DECIMALS, "0").slice(0, USDC_DECIMALS));
}

/** `1.5` USDC as units, exactly. */
export function units(usdc: string): bigint {
  const [whole = "0", fraction = ""] = usdc.split(".");
  return BigInt(whole) * UNITS_PER_USDC + BigInt(fraction.padEnd(USDC_DECIMALS, "0"));
}

export const short = (value: string): string => (value.length > 16 ? `${value.slice(0, 6)}…${value.slice(-6)}` : value);
