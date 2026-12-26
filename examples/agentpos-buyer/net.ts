/**
 * Testnet constants and accounts of this demo. The accounts are created on
 * the first run and kept in `.state.json`, which is git-ignored: it holds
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

export const PORTS = { evaluator: 4061, facilitator: 4062, store: 4063, otherStore: 4064 } as const;
export const URLS = {
  evaluator: `http://127.0.0.1:${PORTS.evaluator}/mcp`,
  facilitator: `http://localhost:${PORTS.facilitator}`,
  store: `http://localhost:${PORTS.store}`,
  otherStore: `http://localhost:${PORTS.otherStore}`,
} as const;

export const here = (file: string): string => fileURLToPath(new URL(file, import.meta.url));

export interface State {
  /** Testnet secret of the account the AgentPOS buyer pays from. */
  buyer: string;
  /** Testnet secret of the wallet of the store the owner listed. */
  store: string;
  /** Testnet secret of the wallet of a store the owner never listed. */
  otherStore: string;
  /** Testnet secret of the account that pays the network fees of the local facilitator. */
  feePayer: string;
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

/** Creates and funds the accounts once. Test USDC is bought with test XLM on the testnet exchange. */
export async function setup(): Promise<State> {
  const state: State = existsSync(STATE_FILE)
    ? (JSON.parse(readFileSync(STATE_FILE, "utf8")) as State)
    : { buyer: Keypair.random().secret(), store: Keypair.random().secret(), otherStore: Keypair.random().secret(), feePayer: Keypair.random().secret() };
  const save = (): void => writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  const buyer = Keypair.fromSecret(state.buyer);
  const buyUsdc = Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "500", destination: buyer.publicKey(), destAsset: USDC, destAmount: "20" });
  if (state.funded) {
    // Each run spends 5 test USDC, and the x402 client simulates a transfer when it signs, before
    // KYP is asked: to try the 8 USDC purchase of scene 3 the account must hold 8 after paying 4.
    if ((await usdcBalance(buyer.publicKey())) < 14n * UNITS_PER_USDC) await submit([buyUsdc], buyer);
    return state;
  }
  save();
  const all = [buyer, Keypair.fromSecret(state.store), Keypair.fromSecret(state.otherStore), Keypair.fromSecret(state.feePayer)];
  for (const key of all) {
    const funded = await fetch(`https://friendbot.stellar.org?addr=${key.publicKey()}`);
    // 400 means the account exists already, from a run that stopped halfway.
    if (!funded.ok && funded.status !== 400) throw new Error(`friendbot answered ${funded.status}`);
  }
  await submit([Operation.changeTrust({ asset: USDC })], Keypair.fromSecret(state.store));
  await submit([Operation.changeTrust({ asset: USDC })], Keypair.fromSecret(state.otherStore));
  await submit([Operation.changeTrust({ asset: USDC }), buyUsdc], buyer);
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
