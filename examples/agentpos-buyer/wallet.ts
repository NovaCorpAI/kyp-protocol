/**
 * A paying account for `public.ts`, made on this computer, for when a wallet
 * app does not export a secret key. The key is written to `.state.wallet.json`
 * (git-ignored) and never printed.
 *
 *   node wallet.ts new               creates the key and prints the public address
 *   node wallet.ts trust [--mainnet] adds the USDC trustline, once the address holds some XLM
 *   node wallet.ts show              the address and what it holds, read from the ledger
 *
 * Keep little in it: a key in a file is as safe as the computer it is on.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { here } from "./net.ts";

export const WALLET_FILE = here("./.state.wallet.json");
const NETS = {
  mainnet: { horizon: "https://horizon.stellar.org", passphrase: Networks.PUBLIC, issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" },
  testnet: { horizon: "https://horizon-testnet.stellar.org", passphrase: Networks.TESTNET, issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" },
} as const;

const fail = (code: string, message: string, hint: string): never => {
  console.error(JSON.stringify({ code, message, hint }));
  process.exit(1);
};

/** The secret of the local wallet, or undefined when there is none. Read by `public.ts`. */
export function walletSecret(): string | undefined {
  return existsSync(WALLET_FILE) ? (JSON.parse(readFileSync(WALLET_FILE, "utf8")) as { secret: string }).secret : undefined;
}

if (import.meta.main) {
  const [command, flag] = process.argv.slice(2);
  const net = NETS[flag === "--mainnet" ? "mainnet" : "testnet"];
  const secret = walletSecret();

  if (command === "new") {
    if (secret) fail("WALLET_EXISTS", `${WALLET_FILE} already holds a key`, "a key is never overwritten: use `node wallet.ts show`, or move the file away first");
    const created = Keypair.random();
    writeFileSync(WALLET_FILE, `${JSON.stringify({ secret: created.secret() })}\n`, { mode: 0o600 });
    console.log(JSON.stringify({ address: created.publicKey(), next: "send it 3 XLM, then run `node wallet.ts trust --mainnet`, then send it the USDC" }));
  } else if (command === "trust" || command === "show") {
    if (!secret) fail("NO_WALLET", "there is no local wallet", "run `node wallet.ts new` first");
    const keys = Keypair.fromSecret(secret!);
    const horizon = new Horizon.Server(net.horizon);
    const account = await horizon.loadAccount(keys.publicKey()).catch(() => fail("ACCOUNT_NOT_FUNDED", `${keys.publicKey()} does not exist on this network yet`, "send it 3 XLM first; on mainnet add --mainnet"));
    if (command === "trust") {
      const tx = new TransactionBuilder(account, { fee: String(Number(BASE_FEE) * 100), networkPassphrase: net.passphrase })
        .addOperation(Operation.changeTrust({ asset: new Asset("USDC", net.issuer) }))
        .setTimeout(60)
        .build();
      tx.sign(keys);
      const sent = await horizon.submitTransaction(tx);
      console.log(JSON.stringify({ address: keys.publicKey(), trustline: "USDC", transaction: sent.hash }));
    } else {
      const fresh = await horizon.loadAccount(keys.publicKey());
      console.log(JSON.stringify({ address: keys.publicKey(), balances: fresh.balances.map((b) => ({ asset: "asset_code" in b ? b.asset_code : "XLM", balance: b.balance })) }));
    }
  } else {
    fail("USAGE", "node wallet.ts new | trust [--mainnet] | show [--mainnet]", "start with `new`");
  }
}
