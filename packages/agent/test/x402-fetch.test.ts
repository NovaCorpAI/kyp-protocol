import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createEvaluatorServer, decide, memoryReviews, parsePolicy, type EvaluatorConfig } from "kyp-evaluator";
import { publicKeyFromSeed, readKypVerdict, verifyVerdict, type Verdict } from "kyp-protocol";
import { beforeAll, describe, expect, it } from "vitest";
import { createKypClient, KypPaymentRefused, kypX402Fetch, x402Payment, type KypClient, type PaymentCheck } from "../src/index.ts";

const SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const USDC = `stellar:testnet/sep41:${SAC}`;
const PAYER_ADDRESS = "GDQ6OAYCKEAFLFKGWI45PC4Q6HPNFCZBZLIZYTELC3BHQ3WSB6RQEMJT";
const STORE_ADDRESS = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const STRANGER_ADDRESS = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const PAYER = `stellar:testnet:${PAYER_ADDRESS}`;
const STORE = `stellar:testnet:${STORE_ADDRESS}`;
const CHECKOUT = "https://store.test/agentpos/checkout?cart=c1";
const policyText = JSON.stringify({
  payers: [PAYER],
  rails: [{ protocol: "x402", network: "stellar:testnet" }],
  assets: [{ asset: USDC, decimals: 7, cap: "50000000", reviewAbove: "20000000" }],
  payees: [STORE],
});

const requirement = (amount: string, payTo = STORE_ADDRESS) => ({ scheme: "exact", network: "stellar:testnet", asset: SAC, amount, payTo, maxTimeoutSeconds: 60 });
/** What an x402 v2 client puts in PAYMENT-SIGNATURE. */
const signedPayload = (amount: string, payTo?: string, extra: Record<string, unknown> = {}) => ({
  x402Version: 2,
  resource: { url: CHECKOUT, description: "Café de grano, 250 g" },
  accepted: requirement(amount, payTo),
  payload: { transaction: "AAAA-signed-by-the-agent" },
  ...extra,
});
const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64");
const decode = (header: string): Record<string, unknown> => JSON.parse(Buffer.from(header, "base64").toString("utf8")) as Record<string, unknown>;
const asked = (amount: string, payTo?: string): PaymentCheck => x402Payment({ payer: PAYER_ADDRESS, accepted: requirement(amount, payTo), decimals: 7 });

let config: EvaluatorConfig;
let kyp: KypClient;
const reviews = memoryReviews();

const clientFor = (keys: string[] = [config.key]): KypClient =>
  createKypClient({
    trustedKeys: keys,
    connect: async () => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await createEvaluatorServer(config).connect(serverSide);
      return clientSide;
    },
  });

/** A store's network: records what reached it. */
function network() {
  const sent: { input: RequestInfo | URL; init: RequestInit | undefined; headers: Headers }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    sent.push({ input, init, headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)) });
    return new Response(JSON.stringify({ orderId: "o1" }), { status: 200 });
  };
  return { sent, fetch };
}

const guarded = (net: ReturnType<typeof network>, extra: Partial<Parameters<typeof kypX402Fetch>[0]> = {}) => kypX402Fetch({ kyp, payer: PAYER_ADDRESS, decimals: 7, fetch: net.fetch, ...extra });
const pay = (fetch: typeof globalThis.fetch, amount: string, payTo?: string) => fetch(CHECKOUT, { method: "POST", headers: { "PAYMENT-SIGNATURE": encode(signedPayload(amount, payTo)) } });
const refusal = async (attempt: Promise<unknown>): Promise<KypPaymentRefused> => {
  const error = await attempt.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof KypPaymentRefused)) throw new Error(`expected a refusal, got ${String(error)}`);
  return error;
};

beforeAll(async () => {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  config = { policy: parsePolicy(policyText), policyText, seed, key: await publicKeyFromSeed(seed), id: "https://evaluator.test", reviews };
  kyp = clientFor();
});

describe("kypX402Fetch: configuration", () => {
  it.each([-1, 1.5, Number.NaN])("refuses decimals of %s", (decimals) => {
    expect(() => kypX402Fetch({ kyp, payer: PAYER_ADDRESS, decimals })).toThrow(TypeError);
  });
});

describe("kypX402Fetch: requests that carry no payment", () => {
  it("passes them through exactly as they came", async () => {
    const net = network();
    const init = { method: "POST", headers: { accept: "application/json" } };
    const response = await guarded(net)(CHECKOUT, init);
    expect(response.status).toBe(200);
    expect(net.sent).toHaveLength(1);
    expect(net.sent[0]!.input).toBe(CHECKOUT);
    expect(net.sent[0]!.init).toBe(init);
  });
  it("passes a Request object through untouched", async () => {
    const net = network();
    const request = new Request(CHECKOUT, { method: "POST" });
    await guarded(net)(request);
    expect(net.sent[0]!.input).toBe(request);
  });
  it("does not ask the evaluator about them", async () => {
    const net = network();
    const never: KypClient = { check: () => Promise.reject(new Error("asked")) };
    await expect(guarded(net, { kyp: never })(CHECKOUT)).resolves.toBeInstanceOf(Response);
  });
});

describe("kypX402Fetch: a payment the evaluator allows", () => {
  it("leaves with a verdict that verifies for the payment it carries", async () => {
    const net = network();
    const response = await pay(guarded(net), "10000000");
    expect(response.status).toBe(200);
    expect(net.sent).toHaveLength(1);
    const payload = decode(net.sent[0]!.headers.get("payment-signature")!);
    const verdict = readKypVerdict(payload);
    expect(verdict).toBeDefined();
    const payment = asked("10000000");
    expect((await verifyVerdict(verdict!, { trustedKeys: [config.key], payment, offer: payment.offer! })).ok).toBe(true);
  });
  it("keeps what the client signed, and any other extension", async () => {
    const net = network();
    const original = signedPayload("10000000", undefined, { extensions: { other: { a: 1 } } });
    await guarded(net)(CHECKOUT, { method: "POST", headers: { "PAYMENT-SIGNATURE": encode(original) } });
    const payload = decode(net.sent[0]!.headers.get("payment-signature")!);
    expect(payload.payload).toEqual(original.payload);
    expect(payload.accepted).toEqual(original.accepted);
    expect(payload.resource).toEqual(original.resource);
    expect((payload.extensions as Record<string, unknown>).other).toEqual({ a: 1 });
    expect((payload.extensions as Record<string, unknown>).kyp).toBeDefined();
  });
  it("keeps the method, the body and the other headers", async () => {
    const net = network();
    await guarded(net)(CHECKOUT, { method: "POST", body: "{}", headers: { "PAYMENT-SIGNATURE": encode(signedPayload("10000000")), "content-type": "application/json" } });
    expect(net.sent[0]!.init?.method).toBe("POST");
    expect(net.sent[0]!.init?.body).toBe("{}");
    expect(net.sent[0]!.headers.get("content-type")).toBe("application/json");
  });
  it("reads the payment from a Request object", async () => {
    const net = network();
    const request = new Request(CHECKOUT, { method: "POST", headers: { "payment-signature": encode(signedPayload("10000000")) } });
    await guarded(net)(request);
    expect(readKypVerdict(decode(net.sent[0]!.headers.get("payment-signature")!))).toBeDefined();
  });
  it("passes the context to the evaluator", async () => {
    const net = network();
    const seen: PaymentCheck[] = [];
    const spy: KypClient = { check: (p) => (seen.push(p), kyp.check(p)) };
    await pay(guarded(net, { kyp: spy, context: "coffee for the office" }), "10000000");
    expect(seen[0]!.context).toBe("coffee for the office");
    expect(seen[0]!.payer).toBe(PAYER);
    expect(seen[0]!.payee).toBe(STORE);
  });
});

describe("kypX402Fetch: a payment held for the owner", () => {
  it("does not leave, and says how the owner finds it", async () => {
    const net = network();
    const error = await refusal(pay(guarded(net), "30000000"));
    expect(error).toMatchObject({ decision: "hold", code: "ABOVE_REVIEW_THRESHOLD" });
    expect(error.review).toEqual(expect.any(String));
    expect(error.verdict?.body.decision).toBe("hold");
    expect(net.sent).toHaveLength(0);
  });
  it("stays held while the owner has not decided", async () => {
    const net = network();
    const fetch = guarded(net);
    const first = await refusal(pay(fetch, "30000010"));
    const second = await refusal(pay(fetch, "30000010"));
    expect(second.decision).toBe("hold");
    expect(second.review).toBe(first.review);
    expect(net.sent).toHaveLength(0);
  });
  it("leaves once the owner approves, with no bookkeeping by the caller", async () => {
    const net = network();
    const fetch = guarded(net);
    const held = await refusal(pay(fetch, "30000020"));
    decide(reviews, held.review!, "approved");
    const response = await pay(fetch, "30000020");
    expect(response.status).toBe(200);
    expect((readKypVerdict(decode(net.sent[0]!.headers.get("payment-signature")!)) as Verdict).body.decision).toBe("allow");
  });
  it("is blocked once the owner rejects", async () => {
    const net = network();
    const fetch = guarded(net);
    const held = await refusal(pay(fetch, "30000030"));
    decide(reviews, held.review!, "rejected");
    const error = await refusal(pay(fetch, "30000030"));
    expect(error).toMatchObject({ decision: "block", code: "REVIEW_REJECTED" });
    expect(net.sent).toHaveLength(0);
  });
  it("does not stretch an approval to another amount", async () => {
    const net = network();
    const fetch = guarded(net);
    const held = await refusal(pay(fetch, "30000040"));
    decide(reviews, held.review!, "approved");
    const other = await refusal(pay(fetch, "30000041"));
    expect(other.decision).toBe("hold");
    expect(other.review).not.toBe(held.review);
    expect(net.sent).toHaveLength(0);
  });
  it("takes the review from the caller when the caller keeps it", async () => {
    const net = network();
    const held = await refusal(pay(guarded(net), "30000050"));
    decide(reviews, held.review!, "approved");
    // Another instance, as after a restart: it remembers nothing, the caller does.
    const response = await pay(guarded(net, { reviewFor: (p) => (p.amount.value === "30000050" ? held.review : undefined) }), "30000050");
    expect(response.status).toBe(200);
  });
});

describe("kypX402Fetch: a payment the evaluator blocks", () => {
  it("does not leave when it is over the cap", async () => {
    const net = network();
    const error = await refusal(pay(guarded(net), "60000000"));
    expect(error).toMatchObject({ decision: "block", code: "ABOVE_PAYMENT_CAP" });
    expect(error.verdict?.body.decision).toBe("block");
    expect(net.sent).toHaveLength(0);
  });
  it("does not leave when the store is paid at an account the owner did not list", async () => {
    const net = network();
    const error = await refusal(pay(guarded(net), "10000000", STRANGER_ADDRESS));
    expect(error).toMatchObject({ decision: "block", code: "PAYEE_NOT_ALLOWED" });
    expect(net.sent).toHaveLength(0);
  });
  it("does not leave when the paying account is not one the evaluator serves", async () => {
    const net = network();
    const error = await refusal(pay(guarded(net, { payer: STRANGER_ADDRESS }), "10000000"));
    expect(error.decision).toBe("block");
    expect(net.sent).toHaveLength(0);
  });
});

describe("kypX402Fetch: fails closed", () => {
  const cases: [string, string][] = [
    ["is not base64", "%%%not base64%%%"],
    ["is not JSON", Buffer.from("not json").toString("base64")],
    ["is not an object", encode("a string")],
    ["names no accepted requirement", encode({ x402Version: 2, payload: {} })],
    ["has an accepted requirement that is a list", encode({ x402Version: 2, accepted: [requirement("10000000")] })],
    ["names no payee", encode({ x402Version: 2, accepted: { network: "stellar:testnet", asset: SAC, amount: "10000000" } })],
    ["has an amount that is not an integer", encode(signedPayload("1.5"))],
    ["has a negative amount", encode(signedPayload("-10000000"))],
    ["is for a network with no known asset id", encode({ x402Version: 2, accepted: { network: "cosmos:hub", asset: "x", amount: "1", payTo: "y" } })],
  ];
  it.each(cases)("a payment header that %s is not sent", async (_name, header) => {
    const net = network();
    const error = await refusal(guarded(net)(CHECKOUT, { method: "POST", headers: { "PAYMENT-SIGNATURE": header } }));
    expect(error).toMatchObject({ decision: "block", code: "X402_PAYMENT_UNREADABLE" });
    expect(net.sent).toHaveLength(0);
  });
  it("an x402 v1 payment is not sent", async () => {
    const net = network();
    const error = await refusal(guarded(net)(CHECKOUT, { method: "POST", headers: { "X-PAYMENT": encode({ x402Version: 1 }) } }));
    expect(error).toMatchObject({ decision: "block", code: "X402_VERSION_UNSUPPORTED" });
    expect(net.sent).toHaveLength(0);
  });
  it("no evaluator, no payment", async () => {
    const net = network();
    const down = createKypClient({ trustedKeys: [config.key], connect: () => Promise.reject(new Error("connection refused")) });
    const error = await refusal(pay(guarded(net, { kyp: down }), "10000000"));
    expect(error).toMatchObject({ decision: "block", code: "EVALUATOR_UNREACHABLE" });
    expect(net.sent).toHaveLength(0);
  });
  it("a verdict signed by a key the owner did not configure is not enough", async () => {
    const net = network();
    const error = await refusal(pay(guarded(net, { kyp: clientFor(["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="]) }), "10000000"));
    expect(error).toMatchObject({ decision: "block", code: "KYP_UNTRUSTED_EVALUATOR" });
    expect(net.sent).toHaveLength(0);
  });
  it("what the store answers is returned as it is, also when it refuses", async () => {
    const refused: typeof globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: "KYP_REPLAYED" } }), { status: 402 });
    const response = await pay(kypX402Fetch({ kyp, payer: PAYER_ADDRESS, decimals: 7, fetch: refused }), "10000001");
    expect(response.status).toBe(402);
  });
});
