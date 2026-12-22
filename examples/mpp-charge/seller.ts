/**
 * The seller: a plain MPP server (Stellar charge method) that settles nothing
 * without a KYP verdict. One line per route does it: `requireVerdict` sits in
 * front of MPP's own handler. MPP still issues the challenge and still
 * verifies and broadcasts the payment; KYP only decides whether it gets there.
 */
import express from "express";
import { Mppx } from "mppx/express";
import { Store } from "mppx/server";
import * as stellar from "@stellar/mpp/charge/server";
import { requireVerdict } from "kyp-mpp";
import { NETWORK, PRICES, USDC_DECIMALS, USDC_SAC } from "./net.ts";

const recipient = process.env.SELLER_ADDRESS!;
const trustedKeys = (process.env.KYP_TRUSTED_KEYS ?? "").split(",").filter(Boolean);
const log = (event: Record<string, unknown>): void => console.log(JSON.stringify({ process: "seller", ...event }));

const mppx = Mppx.create({
  secretKey: process.env.MPP_SECRET_KEY!,
  methods: [stellar.charge({ recipient, currency: USDC_SAC, network: NETWORK, store: Store.memory() })],
});

const kyp = requireVerdict({
  trustedKeys,
  network: NETWORK,
  decimals: USDC_DECIMALS,
  onAllowed: ({ verdict, transfer }) => log({ event: "verdict accepted", verdict: verdict.body.id, amount: transfer.amount }),
});

const app = express();
for (const [name, amount] of Object.entries(PRICES)) {
  app.get(`/${name}`, kyp, mppx.charge({ amount, description: name }), (_req, res) => {
    log({ event: "delivered", item: name });
    res.json({ item: name, price: `${amount} USDC` });
  });
}
app.listen(Number(process.env.PORT), "127.0.0.1", () => log({ event: "listening", port: Number(process.env.PORT) }));
