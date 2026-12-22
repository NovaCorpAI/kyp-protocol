import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Account, Address, Asset, Contract, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal } from "@stellar/stellar-sdk";
import { createKypClient, type KypClient, type PaymentCheck } from "kyp-agent";
import { createEvaluatorServer, decide, memoryReviews, parsePolicy, type EvaluatorConfig } from "kyp-evaluator";
import { publicKeyFromSeed, signVerdict, type Verdict, type VerdictBody } from "kyp-protocol";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  KYP_VERDICT_HEADER,
  KypPaymentRefused,
  MPP_PROTOCOL,
  createChargeGate,
  decodeVerdictHeader,
  encodeVerdictHeader,
  kypMppClient,
  mppPayment,
  readTransfer,
  requireVerdict,
  type ChargeGateResult,
  type StellarChargeRequest,
} from "../src/index.ts";

const NETWORK = "stellar:testnet";
const SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const OTHER_TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const payerKey = Keypair.random();
const PAYER = payerKey.publicKey();
const SELLER = Keypair.random().publicKey();
const STRANGER = Keypair.random().publicKey();
const USDC = `${NETWORK}/sep41:${SAC}`;
const policyText = JSON.stringify({
  payers: [`${NETWORK}:${PAYER}`],
  rails: [{ protocol: "mpp", network: NETWORK }],
  assets: [{ asset: USDC, decimals: 7, cap: "50000000", reviewAbove: "20000000" }],
  payees: [`${NETWORK}:${SELLER}`],
});

const chargeRequest = (amount: string, extra: Partial<StellarChargeRequest> = {}): StellarChargeRequest => ({ amount, currency: SAC, recipient: SELLER, methodDetails: { network: NETWORK }, ...extra });
const challenge = (amount: string, id = `challenge-${amount}`) => ({ id, method: "stellar", intent: "charge", realm: "seller.test", request: chargeRequest(amount) });

type TransferOptions = { from?: string; to?: string; token?: string; fn?: string; passphrase?: string };

/** The envelope a pull-mode client sends: one SEP-41 transfer, signed. */
function transferXdr(amount: string, options: TransferOptions = {}): string {
  const from = options.from ?? PAYER;
  const tx = new TransactionBuilder(new Account(from, "1"), { fee: "100", networkPassphrase: options.passphrase ?? Networks.TESTNET })
    .addOperation(new Contract(options.token ?? SAC).call(options.fn ?? "transfer", new Address(from).toScVal(), new Address(options.to ?? SELLER).toScVal(), nativeToScVal(BigInt(amount), { type: "i128" })))
    .setTimeout(60)
    .build();
  if (from === PAYER) tx.sign(payerKey);
  return tx.toXDR();
}
const credential = (payload: unknown, id = "challenge-1"): string =>
  `Payment ${Buffer.from(JSON.stringify({ challenge: { id, method: "stellar", intent: "charge", realm: "seller.test", request: "e30" }, payload }), "utf8").toString("base64url")}`;
const paying = (amount: string, options: TransferOptions = {}): string => credential({ type: "transaction", transaction: transferXdr(amount, options) });

let config: EvaluatorConfig;
let kyp: KypClient;
const reviews = memoryReviews();
const logged: Record<string, unknown>[] = [];

const ask = (amount: string, extra: Partial<PaymentCheck> = {}): PaymentCheck => ({ ...mppPayment({ payer: PAYER, request: chargeRequest(amount), decimals: 7 }), ...extra });
async function verdictFor(amount: string, extra: Partial<PaymentCheck> = {}): Promise<Verdict> {
  const outcome = await kyp.check(ask(amount, extra));
  if (outcome.verdict === undefined) throw new Error(`no verdict: ${JSON.stringify(outcome)}`);
  return outcome.verdict;
}
/** The same verdict with some of its body changed, signed again by the same evaluator. */
const resigned = async (verdict: Verdict, change: (body: VerdictBody) => VerdictBody): Promise<Verdict> => signVerdict(change(structuredClone(verdict.body)), config.seed);
const gate = (options: Partial<Parameters<typeof createChargeGate>[0]> = {}) => createChargeGate({ trustedKeys: [config.key], network: NETWORK, decimals: 7, ...options });
const refusal = (result: ChargeGateResult): string => (result.ok ? "ok" : result.error.code);

beforeAll(async () => {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  config = { policy: parsePolicy(policyText), policyText, seed, key: await publicKeyFromSeed(seed), id: "https://evaluator.test", reviews, log: (e) => logged.push(e) };
  kyp = createKypClient({
    trustedKeys: [config.key],
    connect: async () => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await createEvaluatorServer(config).connect(serverSide);
      return clientSide;
    },
  });
});

describe("mppPayment", () => {
  it("describes a Stellar charge with CAIP ids, the integer amount and the request as the offer", () => {
    const request = chargeRequest("10000000");
    expect(mppPayment({ payer: PAYER, request, decimals: 7, context: "weekly summary" })).toEqual({
      payer: `${NETWORK}:${PAYER}`,
      payee: `${NETWORK}:${SELLER}`,
      amount: { value: "10000000", asset: USDC, decimals: 7 },
      rail: { protocol: "mpp", network: NETWORK },
      offer: JSON.stringify(request),
      context: "weekly summary",
    });
    expect(MPP_PROTOCOL).toBe("mpp");
  });

  it("leaves a payer that is already CAIP-10 alone, and adds no context that was not given", () => {
    const described = mppPayment({ payer: `${NETWORK}:${PAYER}`, request: chargeRequest("1"), decimals: 7 });
    expect(described.payer).toBe(`${NETWORK}:${PAYER}`);
    expect("context" in described).toBe(false);
  });

  it("follows the network the challenge names", () => {
    const described = mppPayment({ payer: PAYER, request: chargeRequest("1", { methodDetails: { network: "stellar:pubnet" } }), decimals: 7 });
    expect(described.rail.network).toBe("stellar:pubnet");
    expect(described.amount.asset).toBe(`stellar:pubnet/sep41:${SAC}`);
  });

  it.each([
    ["no methodDetails", { methodDetails: undefined }],
    ["no network", { methodDetails: {} }],
    ["a network of another chain", { methodDetails: { network: "eip155:8453" } }],
    ["a network that is not text", { methodDetails: { network: 5 as unknown as string } }],
  ])("refuses a challenge with %s", (_name, extra) => {
    expect(() => mppPayment({ payer: PAYER, request: chargeRequest("1", extra as Partial<StellarChargeRequest>), decimals: 7 })).toThrow(TypeError);
  });

  it.each(["1.5", "-1", "01", "", "1e7", " 1", "0x10", "ten"])("refuses the amount %j: money is an integer in the smallest unit", (amount) => {
    expect(() => mppPayment({ payer: PAYER, request: chargeRequest(amount), decimals: 7 })).toThrow(TypeError);
  });

  it("refuses an amount that is a number, not text", () => {
    expect(() => mppPayment({ payer: PAYER, request: chargeRequest(10000000 as unknown as string), decimals: 7 })).toThrow(TypeError);
  });

  it.each([-1, 1.5, Number.NaN])("refuses %s decimals", (decimals) => {
    expect(() => mppPayment({ payer: PAYER, request: chargeRequest("1"), decimals })).toThrow(TypeError);
  });
});

describe("the KYP-Verdict header", () => {
  it("carries a verdict there and back unchanged, in characters a header allows", async () => {
    const verdict = await verdictFor("10000000");
    const header = encodeVerdictHeader(verdict);
    expect(header).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeVerdictHeader(header)).toEqual(verdict);
    expect(KYP_VERDICT_HEADER).toBe("KYP-Verdict");
  });

  it.each([
    ["nothing", ""],
    ["text that is not base64url", "{not base64}"],
    ["base64url of text that is not JSON", Buffer.from("allow, trust me").toString("base64url")],
    ["standard base64 with padding", `${Buffer.from("{}").toString("base64")}=`],
  ])("reads %s as no verdict", (_name, value) => {
    expect(decodeVerdictHeader(value)).toBeUndefined();
  });
});

describe("readTransfer", () => {
  const build = (add: (builder: TransactionBuilder) => TransactionBuilder): string =>
    add(new TransactionBuilder(new Account(PAYER, "1"), { fee: "100", networkPassphrase: Networks.TESTNET })).setTimeout(60).build().toXDR();
  const transferCall = (...args: Parameters<Contract["call"]>[1][]) => new Contract(SAC).call("transfer", ...args);

  it("reads who pays whom, how much, and on which token", () => {
    expect(readTransfer(transferXdr("12345"))).toEqual({ from: PAYER, to: SELLER, amount: "12345", currency: SAC });
  });

  it("reads a transfer to a contract account", () => {
    expect(readTransfer(transferXdr("5", { to: OTHER_TOKEN }))?.to).toBe(OTHER_TOKEN);
  });

  it("reads amounts beyond what a float holds, exactly", () => {
    expect(readTransfer(transferXdr("90071992547409930001"))?.amount).toBe("90071992547409930001");
  });

  it("reads nothing from a call that is not transfer", () => {
    expect(readTransfer(transferXdr("5", { fn: "approve" }))).toBeUndefined();
  });

  it("reads nothing from a transaction with two operations", () => {
    const call = () => transferCall(new Address(PAYER).toScVal(), new Address(SELLER).toScVal(), nativeToScVal(1n, { type: "i128" }));
    expect(readTransfer(build((b) => b.addOperation(call()).addOperation(call())))).toBeUndefined();
  });

  it("reads nothing from a classic payment", () => {
    expect(readTransfer(build((b) => b.addOperation(Operation.payment({ destination: SELLER, asset: Asset.native(), amount: "1" }))))).toBeUndefined();
  });

  it("reads nothing from a fee bump: the server did not ask for one", () => {
    const inner = TransactionBuilder.fromXDR(transferXdr("5"), Networks.TESTNET);
    const bump = TransactionBuilder.buildFeeBumpTransaction(Keypair.random(), "200", inner as Parameters<typeof TransactionBuilder.buildFeeBumpTransaction>[2], Networks.TESTNET);
    expect(readTransfer(bump.toXDR())).toBeUndefined();
  });

  it("reads nothing from a transfer with the wrong number of arguments", () => {
    expect(readTransfer(build((b) => b.addOperation(transferCall(new Address(PAYER).toScVal(), new Address(SELLER).toScVal()))))).toBeUndefined();
  });

  it("reads nothing from a transfer whose amount is not a number", () => {
    expect(readTransfer(build((b) => b.addOperation(transferCall(new Address(PAYER).toScVal(), new Address(SELLER).toScVal(), nativeToScVal("5")))))).toBeUndefined();
  });

  it.each(["", "not xdr", "AAAA", Buffer.from("{}").toString("base64")])("reads nothing from %j", (value) => {
    expect(readTransfer(value)).toBeUndefined();
  });

  it("reads nothing on a network it does not know", () => {
    expect(readTransfer(transferXdr("5"), "stellar:futurenet")).toBeUndefined();
  });
});

describe("createChargeGate", () => {
  it.each([
    ["no evaluator to trust", { trustedKeys: [] }],
    ["a network of another chain", { network: "eip155:8453" }],
    ["a network it does not know", { network: "stellar:futurenet" }],
    ["negative decimals", { decimals: -1 }],
    ["fractional decimals", { decimals: 6.5 }],
  ])("is not built with %s", (_name, options) => {
    expect(() => gate(options)).toThrow(TypeError);
  });

  it.each([
    ["no Authorization header", undefined],
    ["an empty one", ""],
    ["null", null],
    ["another scheme", "Bearer abc"],
  ])("lets a request with %s through: it is not a payment yet, MPP answers with its challenge", async (_name, authorization) => {
    expect(await gate()({ authorization, verdict: undefined })).toEqual({ ok: true, paying: false });
  });

  it("lets a payment through when a trusted verdict covers exactly that transfer", async () => {
    const verdict = await verdictFor("10000000");
    const result = await gate()({ authorization: paying("10000000"), verdict: encodeVerdictHeader(verdict) });
    expect(result).toEqual({ ok: true, paying: true, verdict, transfer: { from: PAYER, to: SELLER, amount: "10000000", currency: SAC } });
  });

  it("reads the scheme whatever its case", async () => {
    const result = await gate()({ authorization: paying("10000000").replace("Payment", "payment"), verdict: undefined });
    expect(refusal(result)).toBe("KYP_VERDICT_MISSING");
  });

  it("refuses a payment with no verdict, with a typed error an agent can act on", async () => {
    const result = await gate()({ authorization: paying("10000000"), verdict: undefined });
    expect(result).toMatchObject({ ok: false, status: 403, error: { code: "KYP_VERDICT_MISSING" } });
    if (!result.ok) {
      expect(result.error.message).not.toBe("");
      expect(result.error.hint).toContain("KYP-Verdict");
    }
  });

  it.each([
    ["an empty verdict header", "", "KYP_VERDICT_MISSING"],
    ["a verdict header that is not base64url", "{}", "KYP_VERDICT_UNREADABLE"],
    ["a verdict header that is not JSON", Buffer.from("allow").toString("base64url"), "KYP_VERDICT_UNREADABLE"],
  ])("refuses %s", async (_name, header, code) => {
    expect(refusal(await gate()({ authorization: paying("10000000"), verdict: header }))).toBe(code);
  });

  it.each([
    ["null", "null"],
    ["a string", '"allow"'],
    ["an array", "[]"],
    ["an empty object", "{}"],
    ["a body with nothing in it", '{"body":{},"hash":"","signature":""}'],
  ])("refuses a verdict that is %s as malformed", async (_name, json) => {
    expect(refusal(await gate()({ authorization: paying("10000000"), verdict: Buffer.from(json).toString("base64url") }))).toBe("KYP_MALFORMED");
  });

  it.each([
    ["a credential that is not base64url JSON", "Payment !!!"],
    ["a credential that is JSON text, not an object", `Payment ${Buffer.from('"pay"').toString("base64url")}`],
    ["a credential with no payload", `Payment ${Buffer.from("{}").toString("base64url")}`],
    ["a credential whose payload is text", credential("transaction")],
  ])("refuses %s", async (_name, authorization) => {
    expect(refusal(await gate()({ authorization, verdict: "e30" }))).toBe("KYP_PAYMENT_UNREADABLE");
  });

  it.each([
    ["a push payment that was already broadcast", { type: "signedHash", hash: "ab".repeat(32), sourceSignature: "x" }],
    ["a legacy push payment", { type: "hash", hash: "ab".repeat(32) }],
    ["a payload of an unknown type", { type: "voucher" }],
    ["a transaction payload with no transaction", { type: "transaction" }],
    ["a transaction that is not text", { type: "transaction", transaction: 5 }],
  ])("refuses %s: there would be nothing left to stop", async (_name, payload) => {
    expect(refusal(await gate()({ authorization: credential(payload), verdict: "e30" }))).toBe("KYP_PUSH_UNSUPPORTED");
  });

  it("refuses a transaction that is not XDR", async () => {
    const verdict = await verdictFor("10000000");
    expect(refusal(await gate()({ authorization: credential({ type: "transaction", transaction: "AAAA" }), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_PAYMENT_UNREADABLE");
  });

  it("refuses a transaction that calls something other than transfer", async () => {
    const verdict = await verdictFor("10000000");
    const transaction = transferXdr("10000000", { fn: "approve" });
    expect(refusal(await gate()({ authorization: credential({ type: "transaction", transaction }), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_PAYMENT_UNREADABLE");
  });

  it.each<[string, string, TransferOptions]>([
    ["one unit more", "10000001", {}],
    ["one unit less", "9999999", {}],
    ["ten times as much", "100000000", {}],
    ["another payee", "10000000", { to: STRANGER }],
    ["another payer", "10000000", { from: STRANGER }],
    ["another token", "10000000", { token: OTHER_TOKEN }],
  ])("refuses a verdict for 1 USDC shown with a payment of %s", async (_name, amount, where) => {
    const verdict = await verdictFor("10000000");
    expect(refusal(await gate()({ authorization: paying(amount, where), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_PAYMENT_MISMATCH");
  });

  it("refuses a verdict issued for another rail: an x402 verdict does not pay over MPP", async () => {
    const verdict = await resigned(await verdictFor("10000000"), (body) => ({ ...body, rail: { protocol: "x402", network: NETWORK } }));
    expect(refusal(await gate()({ authorization: paying("10000000"), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_PAYMENT_MISMATCH");
  });

  it("refuses a verdict issued for another network", async () => {
    const verdict = await verdictFor("10000000");
    const mainnet = gate({ network: "stellar:pubnet" });
    expect(refusal(await mainnet({ authorization: paying("10000000", { passphrase: Networks.PUBLIC }), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_PAYMENT_MISMATCH");
  });

  it("refuses a verdict whose decimals differ: an amount is never rescaled to compare it", async () => {
    const verdict = await verdictFor("10000000");
    expect(refusal(await gate({ decimals: 6 })({ authorization: paying("10000000"), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_PAYMENT_MISMATCH");
  });

  it("refuses a verdict from an evaluator it does not trust", async () => {
    const verdict = await verdictFor("10000000");
    const elsewhere = gate({ trustedKeys: ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="] });
    expect(refusal(await elsewhere({ authorization: paying("10000000"), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_UNTRUSTED_EVALUATOR");
  });

  it("refuses a well formed verdict a stranger signed with their own key", async () => {
    const verdict = await verdictFor("10000000");
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const theirs = await signVerdict({ ...verdict.body, evaluator: { ...verdict.body.evaluator, key: await publicKeyFromSeed(seed) } }, seed);
    expect(refusal(await gate()({ authorization: paying("10000000"), verdict: encodeVerdictHeader(theirs) }))).toBe("KYP_UNTRUSTED_EVALUATOR");
  });

  it("refuses a verdict whose amount was edited after it was signed", async () => {
    const verdict = await verdictFor("10000000");
    const edited = { ...verdict, body: { ...verdict.body, amount: { ...verdict.body.amount, value: "80000000" } } };
    expect(refusal(await gate()({ authorization: paying("80000000"), verdict: encodeVerdictHeader(edited) }))).toBe("KYP_HASH_MISMATCH");
  });

  it("refuses a verdict whose signature is another verdict's", async () => {
    const [one, other] = [await verdictFor("10000000"), await verdictFor("15000000")];
    expect(refusal(await gate()({ authorization: paying("10000000"), verdict: encodeVerdictHeader({ ...one, signature: other.signature }) }))).toBe("KYP_BAD_SIGNATURE");
  });

  it("refuses a verdict that has expired, and one from the future", async () => {
    const verdict = await verdictFor("10000000");
    const late = gate({ now: () => new Date(Date.parse(verdict.body.expiresAt) + 61_000) });
    expect(refusal(await late({ authorization: paying("10000000"), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_EXPIRED");
    const early = gate({ now: () => new Date(Date.parse(verdict.body.issuedAt) - 61_000) });
    expect(refusal(await early({ authorization: paying("10000000"), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_NOT_YET_VALID");
  });

  it("refuses a hold: it authorizes nothing until the owner decides", async () => {
    const verdict = await verdictFor("30000000");
    expect(verdict.body.decision).toBe("hold");
    expect(refusal(await gate()({ authorization: paying("30000000"), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_HOLD_PENDING");
  });

  it("refuses a block, even shown with the very payment it names", async () => {
    const verdict = await verdictFor("80000000");
    expect(verdict.body.decision).toBe("block");
    expect(refusal(await gate()({ authorization: paying("80000000"), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_BLOCKED");
  });

  it("lets the payment through once the owner has approved the hold", async () => {
    const held = await kyp.check(ask("25000000"));
    if (held.decision !== "hold" || held.review === undefined) throw new Error("expected a hold with a review");
    await decide(reviews, held.review, "approved");
    const approved = await verdictFor("25000000", { review: held.review });
    expect(approved.body.decision).toBe("allow");
    expect((await gate()({ authorization: paying("25000000"), verdict: encodeVerdictHeader(approved) })).ok).toBe(true);
  });

  it("lets one verdict pay once: the second time it is a replay", async () => {
    const verdict = await verdictFor("10000000");
    const one = gate();
    const request = { authorization: paying("10000000"), verdict: encodeVerdictHeader(verdict) };
    expect((await one(request)).ok).toBe(true);
    expect(refusal(await one(request))).toBe("KYP_REPLAYED");
    expect(refusal(await one(request))).toBe("KYP_REPLAYED");
  });

  it("does not spend a verdict on a payment it refused", async () => {
    const verdict = await verdictFor("10000000");
    const one = gate();
    expect(refusal(await one({ authorization: paying("10000001"), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_PAYMENT_MISMATCH");
    expect((await one({ authorization: paying("10000000"), verdict: encodeVerdictHeader(verdict) })).ok).toBe(true);
  });

  it("keeps used verdicts where it is told to, so several servers can share them", async () => {
    const verdict = await verdictFor("10000000");
    const shared = new Set<string>();
    const used = { has: async (id: string) => shared.has(id), add: async (id: string) => void shared.add(id) };
    const request = { authorization: paying("10000000"), verdict: encodeVerdictHeader(verdict) };
    expect((await gate({ used })(request)).ok).toBe(true);
    expect([...shared]).toEqual([verdict.body.id]);
    expect(refusal(await gate({ used })(request))).toBe("KYP_REPLAYED");
  });

  it("refuses a verdict below the level the server asks for", async () => {
    const verdict = await verdictFor("10000000");
    expect(verdict.body.level).toBe(0);
    expect(refusal(await gate({ minLevel: 1 })({ authorization: paying("10000000"), verdict: encodeVerdictHeader(verdict) }))).toBe("KYP_LEVEL_TOO_LOW");
  });

  it("is not fooled by a trusted key list changed after it was built", async () => {
    const verdict = await verdictFor("10000000");
    const keys = [config.key];
    const one = createChargeGate({ trustedKeys: keys, network: NETWORK, decimals: 7 });
    keys.length = 0;
    expect((await one({ authorization: paying("10000000"), verdict: encodeVerdictHeader(verdict) })).ok).toBe(true);
  });
});

describe("requireVerdict", () => {
  const exchange = async (middleware: ReturnType<typeof requireVerdict>, headers: Record<string, string | string[] | undefined>) => {
    const out: { status?: number; body?: unknown; next: unknown[] } = { next: [] };
    await new Promise<void>((resolve) => {
      const res = {
        status(code: number) {
          out.status = code;
          return res;
        },
        json(body: unknown) {
          out.body = body;
          resolve();
        },
      };
      middleware({ headers }, res, (error?: unknown) => {
        out.next.push(error);
        resolve();
      });
    });
    return out;
  };
  const options = () => ({ trustedKeys: [config.key], network: NETWORK, decimals: 7 });

  it("passes a request that carries no payment on to MPP", async () => {
    expect(await exchange(requireVerdict(options()), {})).toEqual({ next: [undefined] });
  });

  it("answers 403 with a typed error and never reaches MPP when the verdict is missing", async () => {
    const out = await exchange(requireVerdict(options()), { authorization: paying("10000000") });
    expect(out.next).toEqual([]);
    expect(out.status).toBe(403);
    expect(out.body).toMatchObject({ code: "KYP_VERDICT_MISSING", message: expect.any(String), hint: expect.any(String) });
  });

  it("passes a covered payment on, and tells the server which verdict covered it", async () => {
    const verdict = await verdictFor("10000000");
    const onAllowed = vi.fn();
    const out = await exchange(requireVerdict({ ...options(), onAllowed }), { authorization: paying("10000000"), "kyp-verdict": encodeVerdictHeader(verdict) });
    expect(out).toEqual({ next: [undefined] });
    expect(onAllowed).toHaveBeenCalledWith({ verdict, transfer: { from: PAYER, to: SELLER, amount: "10000000", currency: SAC } });
  });

  it("does not report a request that was not a payment as allowed", async () => {
    const onAllowed = vi.fn();
    await exchange(requireVerdict({ ...options(), onAllowed }), { authorization: "Bearer abc" });
    expect(onAllowed).not.toHaveBeenCalled();
  });

  it("reads the first value when a header arrives more than once", async () => {
    const verdict = await verdictFor("10000000");
    const out = await exchange(requireVerdict(options()), { authorization: [paying("10000000")], "kyp-verdict": [encodeVerdictHeader(verdict), "e30"] });
    expect(out).toEqual({ next: [undefined] });
  });

  it("hands a failure of the used-verdict store to the server's error handler, and settles nothing", async () => {
    const verdict = await verdictFor("10000000");
    const broken = new Error("store unreachable");
    const used = { has: () => Promise.reject(broken), add: () => undefined };
    const out = await exchange(requireVerdict({ ...options(), used }), { authorization: paying("10000000"), "kyp-verdict": encodeVerdictHeader(verdict) });
    expect(out.next).toEqual([broken]);
    expect(out.status).toBeUndefined();
  });
});

describe("kypMppClient", () => {
  const signedCredential = (id: string): string => credential({ type: "transaction", transaction: "AAAA" }, id);
  const client = (extra: Partial<Parameters<typeof kypMppClient>[0]> = {}) => {
    const calls: { url: string; headers: Headers }[] = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input instanceof Request ? input.url : input), headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)) });
      return new Response("ok");
    });
    return { calls, ...kypMppClient({ kyp, payer: PAYER, decimals: 7, fetch: fetch as unknown as typeof globalThis.fetch, ...extra }) };
  };
  const refusalOf = async (promise: Promise<unknown>): Promise<KypPaymentRefused> => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof KypPaymentRefused) return error;
      throw error;
    }
    throw new Error("expected a refusal");
  };

  it("signs only after an allow, and sends the verdict with that credential", async () => {
    const hooks = client();
    const createCredential = vi.fn(async () => signedCredential("c1"));
    expect(await hooks.onChallenge(challenge("10000000", "c1"), { createCredential })).toBe(signedCredential("c1"));
    expect(createCredential).toHaveBeenCalledTimes(1);
    await hooks.fetch("https://seller.test/report", { headers: { Authorization: signedCredential("c1") } });
    const verdict = decodeVerdictHeader(hooks.calls[0]!.headers.get(KYP_VERDICT_HEADER)!) as Verdict;
    expect(verdict.body).toMatchObject({ decision: "allow", amount: { value: "10000000" }, rail: { protocol: "mpp" } });
    expect(hooks.calls[0]!.headers.get("authorization")).toBe(signedCredential("c1"));
  });

  it("produces a verdict the seller's gate accepts for that payment, end to end", async () => {
    const hooks = client();
    const signed = credential({ type: "transaction", transaction: transferXdr("10000000") }, "c-e2e");
    await hooks.onChallenge(challenge("10000000", "c-e2e"), { createCredential: async () => signed });
    await hooks.fetch("https://seller.test/report", { headers: { Authorization: signed } });
    const sent = hooks.calls[0]!.headers;
    expect((await gate()({ authorization: sent.get("authorization"), verdict: sent.get(KYP_VERDICT_HEADER) })).ok).toBe(true);
  });

  it("sends a verdict once: a second request with the same credential goes without it", async () => {
    const hooks = client();
    await hooks.onChallenge(challenge("10000000", "c2"), { createCredential: async () => signedCredential("c2") });
    await hooks.fetch("https://seller.test/report", { headers: { Authorization: signedCredential("c2") } });
    await hooks.fetch("https://seller.test/report", { headers: { Authorization: signedCredential("c2") } });
    expect(hooks.calls[0]!.headers.has(KYP_VERDICT_HEADER)).toBe(true);
    expect(hooks.calls[1]!.headers.has(KYP_VERDICT_HEADER)).toBe(false);
  });

  it("does not attach one payment's verdict to another payment", async () => {
    const hooks = client();
    await hooks.onChallenge(challenge("10000000", "c3"), { createCredential: async () => signedCredential("c3") });
    await hooks.fetch("https://seller.test/archive", { headers: { Authorization: signedCredential("another") } });
    expect(hooks.calls[0]!.headers.has(KYP_VERDICT_HEADER)).toBe(false);
  });

  it("leaves requests that carry no payment alone", async () => {
    const hooks = client();
    await hooks.fetch("https://seller.test/report");
    await hooks.fetch("https://seller.test/report", { headers: { Authorization: "Bearer abc", Accept: "application/json" } });
    expect(hooks.calls.map((c) => c.headers.has(KYP_VERDICT_HEADER))).toEqual([false, false]);
    expect(hooks.calls[1]!.headers.get("accept")).toBe("application/json");
  });

  it("reads the credential from a Request object too", async () => {
    const hooks = client();
    await hooks.onChallenge(challenge("10000000", "c4"), { createCredential: async () => signedCredential("c4") });
    await hooks.fetch(new Request("https://seller.test/report", { headers: { Authorization: signedCredential("c4") } }));
    expect(hooks.calls[0]!.headers.has(KYP_VERDICT_HEADER)).toBe(true);
  });

  it("signs nothing on a hold, and says how to ask again", async () => {
    const hooks = client();
    const createCredential = vi.fn(async () => signedCredential("c5"));
    const refused = await refusalOf(hooks.onChallenge(challenge("30000000", "c5"), { createCredential }));
    expect(createCredential).not.toHaveBeenCalled();
    expect(refused).toMatchObject({ name: "KypPaymentRefused", decision: "hold", code: "ABOVE_REVIEW_THRESHOLD" });
    expect(refused.review).toMatch(/^review-/);
    expect(refused.hint).toContain("nothing was signed");
  });

  it("asks with the review of an earlier hold, and signs once the owner approved", async () => {
    const waiting = client();
    const held = await refusalOf(waiting.onChallenge(challenge("27000000", "c6"), { createCredential: async () => signedCredential("c6") }));
    const hooks = client({ reviewFor: (payment) => (payment.amount.value === "27000000" ? held.review : undefined) });
    const still = await refusalOf(hooks.onChallenge(challenge("27000000", "c6b"), { createCredential: async () => signedCredential("c6b") }));
    expect(still).toMatchObject({ decision: "hold", review: held.review });
    await decide(reviews, held.review!, "approved");
    const createCredential = vi.fn(async () => signedCredential("c6c"));
    await hooks.onChallenge(challenge("27000000", "c6c"), { createCredential });
    expect(createCredential).toHaveBeenCalledTimes(1);
  });

  it("signs nothing when the owner rejected the hold", async () => {
    const waiting = client();
    const held = await refusalOf(waiting.onChallenge(challenge("28000000", "c7"), { createCredential: async () => signedCredential("c7") }));
    await decide(reviews, held.review!, "rejected");
    const hooks = client({ reviewFor: () => held.review });
    const createCredential = vi.fn(async () => signedCredential("c7b"));
    const refused = await refusalOf(hooks.onChallenge(challenge("28000000", "c7b"), { createCredential }));
    expect(refused.decision).toBe("block");
    expect(createCredential).not.toHaveBeenCalled();
  });

  it("signs nothing on a block", async () => {
    const hooks = client();
    const createCredential = vi.fn(async () => signedCredential("c8"));
    const refused = await refusalOf(hooks.onChallenge(challenge("80000000", "c8"), { createCredential }));
    expect(refused).toMatchObject({ decision: "block", code: "ABOVE_PAYMENT_CAP" });
    expect(createCredential).not.toHaveBeenCalled();
  });

  it("signs nothing for a payee the owner did not list", async () => {
    const hooks = client();
    const createCredential = vi.fn(async () => signedCredential("c9"));
    const refused = await refusalOf(hooks.onChallenge({ ...challenge("10000000", "c9"), request: chargeRequest("10000000", { recipient: STRANGER }) }, { createCredential }));
    expect(refused.decision).toBe("block");
    expect(createCredential).not.toHaveBeenCalled();
  });

  it.each([
    ["another MPP method", { method: "tempo" }],
    ["another intent of the Stellar method", { intent: "channel" }],
  ])("signs nothing for %s: KYP does not cover it", async (_name, change) => {
    const hooks = client();
    const createCredential = vi.fn(async () => signedCredential("c10"));
    const refused = await refusalOf(hooks.onChallenge({ ...challenge("10000000", "c10"), ...change }, { createCredential }));
    expect(refused).toMatchObject({ decision: "block", code: "MPP_METHOD_UNSUPPORTED" });
    expect(createCredential).not.toHaveBeenCalled();
  });

  it.each([
    ["a fractional amount", { amount: "1.5" }],
    ["no network", { methodDetails: {} }],
  ])("signs nothing for a challenge with %s", async (_name, change) => {
    const hooks = client();
    const createCredential = vi.fn(async () => signedCredential("c11"));
    const refused = await refusalOf(hooks.onChallenge({ ...challenge("10000000", "c11"), request: chargeRequest("10000000", change) }, { createCredential }));
    expect(refused).toMatchObject({ decision: "block", code: "MPP_CHALLENGE_UNREADABLE" });
    expect(createCredential).not.toHaveBeenCalled();
  });

  it("signs nothing when the evaluator cannot be reached", async () => {
    const unreachable = createKypClient({ trustedKeys: [config.key], connect: () => Promise.reject(new Error("connection refused")) });
    const hooks = client({ kyp: unreachable });
    const createCredential = vi.fn(async () => signedCredential("c12"));
    const refused = await refusalOf(hooks.onChallenge(challenge("10000000", "c12"), { createCredential }));
    expect(refused).toMatchObject({ decision: "block", code: "EVALUATOR_UNREACHABLE" });
    expect(createCredential).not.toHaveBeenCalled();
  });

  it("signs nothing when the answer comes from an evaluator the owner did not name", async () => {
    const wrongKey = createKypClient({
      trustedKeys: ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="],
      connect: async () => {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        await createEvaluatorServer(config).connect(serverSide);
        return clientSide;
      },
    });
    const hooks = client({ kyp: wrongKey });
    const createCredential = vi.fn(async () => signedCredential("c13"));
    const refused = await refusalOf(hooks.onChallenge(challenge("10000000", "c13"), { createCredential }));
    expect(refused).toMatchObject({ decision: "block", code: "KYP_UNTRUSTED_EVALUATOR" });
    expect(createCredential).not.toHaveBeenCalled();
  });

  it("passes the task to the evaluator, which records its hash", async () => {
    logged.length = 0;
    const hooks = client({ context: "weekly market summary" });
    await hooks.onChallenge(challenge("10000000", "c14"), { createCredential: async () => signedCredential("c14") });
    expect(logged.some((e) => typeof e.contextHash === "string")).toBe(true);
  });

  it("does not hide a failure to sign", async () => {
    const hooks = client();
    await expect(hooks.onChallenge(challenge("10000000", "c15"), { createCredential: () => Promise.reject(new Error("no funds")) })).rejects.toThrow("no funds");
  });
});
