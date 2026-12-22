/**
 * The seller's gate, with no network and no MPP server: what it answers to a
 * request with no payment, and to a signed payment that carries no verdict.
 *
 *   npm install kyp-mpp @stellar/stellar-sdk
 *   node gate-check.mjs
 */
import { Account, Address, Contract, Keypair, Networks, TransactionBuilder, nativeToScVal } from "@stellar/stellar-sdk";
import { createChargeGate, readTransfer } from "kyp-mpp";

const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const payer = Keypair.random();
const seller = Keypair.random().publicKey();

// What a pull-mode MPP client sends: one SEP-41 transfer, signed, inside the credential.
const tx = new TransactionBuilder(new Account(payer.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
  .addOperation(new Contract(USDC).call("transfer", new Address(payer.publicKey()).toScVal(), new Address(seller).toScVal(), nativeToScVal(10_000_000n, { type: "i128" })))
  .setTimeout(60)
  .build();
tx.sign(payer);
const credential = `Payment ${Buffer.from(JSON.stringify({ challenge: { id: "example" }, payload: { type: "transaction", transaction: tx.toXDR() } })).toString("base64url")}`;

// Any evaluator key will do here: no verdict is presented.
const gate = createChargeGate({ trustedKeys: ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="], network: "stellar:testnet", decimals: 7 });

const idle = await gate({ authorization: undefined, verdict: undefined });
console.log(`no credential: ${idle.ok && !idle.paying ? "passes to MPP" : "unexpected"}`);

const unpaid = await gate({ authorization: credential, verdict: undefined });
console.log(`payment without a verdict: ${unpaid.ok ? "let through" : unpaid.error.code}`);

console.log(`transfer read: ${readTransfer(tx.toXDR())?.amount}`);
