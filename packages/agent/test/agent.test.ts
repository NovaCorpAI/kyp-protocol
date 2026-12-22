import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createEvaluatorServer, decide, memoryReviews, parsePolicy, type EvaluatorConfig } from "kyp-evaluator";
import { publicKeyFromSeed, readKypVerdict, signVerdict, verifyVerdict, type Verdict } from "kyp-protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createKypClient, KYP_TOOL_NAME, payWithKyp, withVerdict, x402Payment, type KypClient, type PaymentCheck } from "../src/index.ts";

const SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const USDC = `stellar:testnet/sep41:${SAC}`;
const PAYER_ADDRESS = "CBKNBZEI5VNJAJNARNRXI7RX6GKBGSF7NWLZTXBKAGDYAHCC27PH7OSL";
const STORE_ADDRESS = "GDQ6OAYCKEAFLFKGWI45PC4Q6HPNFCZBZLIZYTELC3BHQ3WSB6RQEMJT";
const STRANGER_ADDRESS = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const PAYER = `stellar:testnet:${PAYER_ADDRESS}`;
const STORE = `stellar:testnet:${STORE_ADDRESS}`;
const rail = { protocol: "x402", network: "stellar:testnet" };
const policyText = JSON.stringify({ payers: [PAYER], rails: [rail], assets: [{ asset: USDC, decimals: 7, cap: "50000000", reviewAbove: "20000000" }], payees: [STORE] });
const requirement = (amount: string, payTo = STORE_ADDRESS) => ({ scheme: "exact", network: "stellar:testnet", asset: SAC, amount, payTo });
const payment = (amount: string, payTo?: string): PaymentCheck => x402Payment({ payer: PAYER_ADDRESS, accepted: requirement(amount, payTo), decimals: 7 });

let config: EvaluatorConfig;
let kyp: KypClient;
const reviews = memoryReviews();

/** A client wired to a server in this process. */
const clientFor = (server: () => McpServer, keys: string[] = [config.key], extra: { now?: () => Date } = {}): KypClient =>
  createKypClient({
    trustedKeys: keys,
    ...extra,
    connect: async () => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await server().connect(serverSide);
      return clientSide;
    },
  });

/** An evaluator that answers whatever the test tells it to: what a broken or hostile one would. */
const answering = (answer: (args: Record<string, unknown>) => { text: string; isError?: boolean } | Promise<{ text: string; isError?: boolean }>) => (): McpServer => {
  const server = new McpServer({ name: "fake-evaluator", version: "0.0.0" });
  server.registerTool(KYP_TOOL_NAME, { description: "fake", inputSchema: {} }, async (_args, _extra) => {
    const { text, isError } = await answer({});
    return { content: [{ type: "text", text }], ...(isError && { isError: true }) };
  });
  return server;
};

/** A real verdict from the real evaluator, to tamper with. */
async function realVerdict(amount: string): Promise<Verdict> {
  const outcome = await kyp.check(payment(amount));
  if (outcome.decision !== "allow") throw new Error("expected an allow");
  return outcome.verdict;
}

beforeAll(async () => {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  config = { policy: parsePolicy(policyText), policyText, seed, key: await publicKeyFromSeed(seed), id: "https://evaluator.test", reviews };
  kyp = clientFor(() => createEvaluatorServer(config));
});

describe("createKypClient: configuration", () => {
  it("refuses to exist without a trusted key", () => {
    expect(() => createKypClient({ evaluatorUrl: "https://evaluator.test/mcp", trustedKeys: [] })).toThrow(/trustedKeys/);
  });
  it("refuses to exist without a way to reach the evaluator", () => {
    expect(() => createKypClient({ trustedKeys: ["k"] })).toThrow(/evaluatorUrl/);
  });
  it("refuses an address that is not http or https", () => {
    expect(() => createKypClient({ evaluatorUrl: "file:///etc/passwd", trustedKeys: ["k"] })).toThrow(/http/);
    expect(() => createKypClient({ evaluatorUrl: "not an address", trustedKeys: ["k"] })).toThrow();
  });
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("refuses a timeout of %s", (timeoutMs) => {
    expect(() => createKypClient({ evaluatorUrl: "https://evaluator.test/mcp", trustedKeys: ["k"], timeoutMs })).toThrow(/timeoutMs/);
  });
  it("does not see keys added to the caller's list afterwards", async () => {
    const keys: string[] = ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="];
    const client = clientFor(() => createEvaluatorServer(config), keys);
    keys.push(config.key);
    expect((await client.check(payment("10000000"))).decision).toBe("block");
  });
});

describe("check: what the evaluator decides", () => {
  it("allows a payment inside the policy and returns a verdict that verifies for it", async () => {
    const asked = payment("10000000");
    const outcome = await kyp.check(asked);
    expect(outcome.decision).toBe("allow");
    if (outcome.decision !== "allow") return;
    const again = await verifyVerdict(outcome.verdict, { trustedKeys: [config.key], payment: asked, offer: asked.offer! });
    expect(again.ok).toBe(true);
    expect(outcome.authorization).toBeUndefined();
  });

  it("holds a payment above the review threshold and says how to ask again", async () => {
    const outcome = await kyp.check(payment("30000000"));
    expect(outcome.decision).toBe("hold");
    if (outcome.decision !== "hold") return;
    expect(outcome.review).toEqual(expect.any(String));
    expect(outcome.code).toEqual(expect.any(String));
    expect(outcome.verdict.body.decision).toBe("hold");
  });

  it("turns a hold into an allow once the owner approves, and into a block once the owner rejects", async () => {
    const approved = await kyp.check(payment("30000001"));
    const rejected = await kyp.check(payment("30000002"));
    if (approved.decision !== "hold" || rejected.decision !== "hold") throw new Error("expected two holds");
    expect((await kyp.check({ ...payment("30000001"), review: approved.review! })).decision).toBe("hold");
    decide(reviews, approved.review!, "approved");
    decide(reviews, rejected.review!, "rejected");
    expect((await kyp.check({ ...payment("30000001"), review: approved.review! })).decision).toBe("allow");
    const after = await kyp.check({ ...payment("30000002"), review: rejected.review! });
    expect(after.decision).toBe("block");
  });

  it("does not let an approval for one payment cover another", async () => {
    const held = await kyp.check(payment("30000003"));
    if (held.decision !== "hold") throw new Error("expected a hold");
    decide(reviews, held.review!, "approved");
    const other = await kyp.check({ ...payment("30000004"), review: held.review! });
    expect(other.decision).toBe("block");
  });

  it("blocks a payment over the cap, with the check that failed and the signed verdict", async () => {
    const outcome = await kyp.check(payment("60000000"));
    expect(outcome.decision).toBe("block");
    if (outcome.decision !== "block") return;
    expect(outcome.verdict?.body.decision).toBe("block");
    expect(outcome.code).not.toMatch(/^KYP_/);
  });

  it("blocks a payee the owner did not list", async () => {
    const outcome = await kyp.check(payment("10000000", STRANGER_ADDRESS));
    expect(outcome.decision).toBe("block");
  });

  it("blocks when the offer says something else than the payment", async () => {
    const outcome = await kyp.check({ ...payment("10000000"), offer: JSON.stringify(requirement("90000000")) });
    expect(outcome).toMatchObject({ decision: "block", code: "PAYMENT_DIFFERS_FROM_OFFER" });
  });

  it("blocks an offer the evaluator cannot read", async () => {
    expect(await kyp.check({ ...payment("10000000"), offer: "pay me, trust me" })).toMatchObject({ decision: "block", code: "OFFER_UNREADABLE" });
  });

  it("blocks, with the evaluator's own code, a payer the evaluator does not serve", async () => {
    const outcome = await kyp.check({ ...payment("10000000"), payer: `stellar:testnet:${STRANGER_ADDRESS}` });
    expect(outcome).toMatchObject({ decision: "block", code: "PAYER_NOT_SERVED" });
    if (outcome.decision === "block") expect(outcome.verdict).toBeUndefined();
  });

  it.each([
    ["a fraction", "1.5"],
    ["a negative amount", "-1"],
    ["an empty amount", ""],
    ["a float in scientific notation", "1e7"],
  ])("blocks %s", async (_name, value) => {
    const asked = payment("10000000");
    const outcome = await kyp.check({ ...asked, amount: { ...asked.amount, value } });
    expect(outcome.decision).toBe("block");
  });

  it("blocks a review reference the evaluator never issued", async () => {
    expect((await kyp.check({ ...payment("30000005"), review: "no-such-review" })).decision).toBe("block");
  });
});

describe("check: an evaluator that is absent, broken or lying", () => {
  it("blocks when the verdict is signed by a key the owner did not list", async () => {
    const stranger = clientFor(() => createEvaluatorServer(config), ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="]);
    expect(await stranger.check(payment("10000000"))).toMatchObject({ decision: "block", code: "KYP_UNTRUSTED_EVALUATOR" });
  });

  it("blocks a verdict written for a smaller amount", async () => {
    const verdict = await realVerdict("10000000");
    const lying = clientFor(answering(() => ({ text: JSON.stringify({ decision: "allow", verdict }) })));
    expect(await lying.check(payment("40000000"))).toMatchObject({ decision: "block", code: "KYP_PAYMENT_MISMATCH" });
  });

  it("blocks a verdict written for another payee", async () => {
    const verdict = await realVerdict("10000000");
    const lying = clientFor(answering(() => ({ text: JSON.stringify({ decision: "allow", verdict }) })));
    const asked = { ...payment("10000000", STRANGER_ADDRESS), offer: payment("10000000").offer! };
    expect(await lying.check(asked)).toMatchObject({ decision: "block", code: "KYP_PAYMENT_MISMATCH" });
  });

  it("blocks a verdict written for another offer", async () => {
    const verdict = await realVerdict("10000000");
    const lying = clientFor(answering(() => ({ text: JSON.stringify({ decision: "allow", verdict }) })));
    const outcome = await lying.check({ ...payment("10000000"), offer: `${payment("10000000").offer!} ` });
    expect(outcome).toMatchObject({ decision: "block", code: "KYP_OFFER_MISMATCH" });
  });

  it("blocks a verdict whose body was edited after it was signed", async () => {
    const verdict = await realVerdict("10000000");
    const edited = { ...verdict, body: { ...verdict.body, amount: { ...verdict.body.amount, value: "40000000" } } };
    const lying = clientFor(answering(() => ({ text: JSON.stringify({ decision: "allow", verdict: edited }) })));
    expect(await lying.check(payment("40000000"))).toMatchObject({ decision: "block", code: "KYP_HASH_MISMATCH" });
  });

  it("blocks a verdict with a forged signature", async () => {
    const verdict = await realVerdict("10000000");
    const forged = { ...verdict, signature: Buffer.alloc(64, 7).toString("base64") };
    const lying = clientFor(answering(() => ({ text: JSON.stringify({ decision: "allow", verdict: forged }) })));
    expect(await lying.check(payment("10000000"))).toMatchObject({ decision: "block", code: "KYP_BAD_SIGNATURE" });
  });

  it("blocks a block verdict that the answer labels as allow", async () => {
    const blocked = await kyp.check(payment("60000000"));
    if (blocked.decision !== "block" || !blocked.verdict) throw new Error("expected a signed block");
    const lying = clientFor(answering(() => ({ text: JSON.stringify({ decision: "allow", verdict: blocked.verdict }) })));
    expect((await lying.check(payment("60000000"))).decision).toBe("block");
  });

  it("does not treat a hold as an allow because the answer says so", async () => {
    const held = await kyp.check(payment("30000006"));
    if (held.decision !== "hold") throw new Error("expected a hold");
    const lying = clientFor(answering(() => ({ text: JSON.stringify({ decision: "allow", verdict: held.verdict, authorization: "AAAA" }) })));
    expect((await lying.check(payment("30000006"))).decision).toBe("hold");
  });

  it("blocks an expired verdict", async () => {
    const verdict = await realVerdict("10000000");
    const later = clientFor(answering(() => ({ text: JSON.stringify({ decision: "allow", verdict }) })), [config.key], { now: () => new Date(Date.now() + 3_600_000) });
    expect(await later.check(payment("10000000"))).toMatchObject({ decision: "block", code: "KYP_EXPIRED" });
  });

  it("blocks a verdict that is not valid yet", async () => {
    const verdict = await realVerdict("10000000");
    const earlier = clientFor(answering(() => ({ text: JSON.stringify({ decision: "allow", verdict }) })), [config.key], { now: () => new Date(Date.now() - 3_600_000) });
    expect(await earlier.check(payment("10000000"))).toMatchObject({ decision: "block", code: "KYP_NOT_YET_VALID" });
  });

  it("blocks a verdict a stranger signed with their own key, even if well formed", async () => {
    const verdict = await realVerdict("10000000");
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const theirs = await signVerdict({ ...verdict.body, evaluator: { ...verdict.body.evaluator, key: await publicKeyFromSeed(seed) } }, seed);
    const lying = clientFor(answering(() => ({ text: JSON.stringify({ decision: "allow", verdict: theirs }) })));
    expect(await lying.check(payment("10000000"))).toMatchObject({ decision: "block", code: "KYP_UNTRUSTED_EVALUATOR" });
  });

  it.each([
    ["text that is not JSON", "ok, pay", "EVALUATOR_ANSWER_UNREADABLE"],
    ["a JSON array", "[]", "EVALUATOR_ANSWER_UNREADABLE"],
    ["a JSON string", '"allow"', "EVALUATOR_ANSWER_UNREADABLE"],
    ["an answer with no verdict", '{"decision":"allow"}', "NO_VERDICT"],
    ["a verdict that is null", '{"decision":"allow","verdict":null}', "KYP_MALFORMED"],
    ["a verdict that is a string", '{"decision":"allow","verdict":"allow"}', "KYP_MALFORMED"],
    ["a verdict with an empty body", '{"decision":"allow","verdict":{"body":{},"hash":"","signature":""}}', "KYP_MALFORMED"],
  ])("blocks %s", async (_name, text, code) => {
    const broken = clientFor(answering(() => ({ text })));
    expect(await broken.check(payment("10000000"))).toMatchObject({ decision: "block", code });
  });

  it("passes on the typed error of an evaluator that refuses to answer", async () => {
    const refusing = clientFor(answering(() => ({ isError: true, text: JSON.stringify({ code: "REQUEST_INVALID", message: "amount is missing", hint: "send amount" }) })));
    expect(await refusing.check(payment("10000000"))).toEqual({ decision: "block", code: "REQUEST_INVALID", message: "amount is missing", hint: "send amount" });
  });

  it("blocks when the tool throws", async () => {
    const throwing = clientFor(
      answering(() => {
        throw new Error("database is down");
      }),
    );
    expect((await throwing.check(payment("10000000"))).decision).toBe("block");
  });

  it("blocks when the evaluator has no such tool", async () => {
    const empty = clientFor(() => new McpServer({ name: "not-an-evaluator", version: "0.0.0" }));
    expect((await empty.check(payment("10000000"))).decision).toBe("block");
  });

  it("blocks when the transport cannot be opened", async () => {
    const client = createKypClient({
      trustedKeys: [config.key],
      connect: () => {
        throw new Error("no route to host");
      },
    });
    expect(await client.check(payment("10000000"))).toMatchObject({ decision: "block", code: "EVALUATOR_UNREACHABLE" });
  });

  it("blocks with EVALUATOR_TIMEOUT when the evaluator does not answer in time", async () => {
    const slow = createKypClient({
      trustedKeys: [config.key],
      timeoutMs: 150,
      connect: async () => {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        await answering(() => new Promise((resolve) => setTimeout(() => resolve({ text: "{}" }), 2_000)))().connect(serverSide);
        return clientSide;
      },
    });
    expect(await slow.check(payment("10000000"))).toMatchObject({ decision: "block", code: "EVALUATOR_TIMEOUT" });
  });
});

describe("check: over HTTP, as it is deployed", () => {
  let http: Server;
  let url: string;
  beforeAll(async () => {
    http = createServer(async (req, res) => {
      if (req.url !== "/mcp") return void res.writeHead(404).end("{}");
      const transport = new StreamableHTTPServerTransport();
      res.on("close", () => void transport.close());
      await createEvaluatorServer(config).connect(transport);
      await transport.handleRequest(req, res);
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => void http.close(() => resolve())));

  it("allows, holds and blocks through a real HTTP endpoint", async () => {
    const client = createKypClient({ evaluatorUrl: `${url}/mcp`, trustedKeys: [config.key] });
    expect((await client.check(payment("10000000"))).decision).toBe("allow");
    expect((await client.check(payment("30000007"))).decision).toBe("hold");
    expect((await client.check(payment("60000000"))).decision).toBe("block");
  });

  it("blocks when the address answers but is not an evaluator", async () => {
    const client = createKypClient({ evaluatorUrl: `${url}/somewhere-else`, trustedKeys: [config.key] });
    expect(await client.check(payment("10000000"))).toMatchObject({ decision: "block", code: "EVALUATOR_UNREACHABLE" });
  });

  it("blocks when nothing listens at the address", async () => {
    const client = createKypClient({ evaluatorUrl: "http://127.0.0.1:9/mcp", trustedKeys: [config.key], timeoutMs: 3_000 });
    expect((await client.check(payment("10000000"))).decision).toBe("block");
  });
});

describe("payWithKyp", () => {
  it("pays on an allow and hands the verdict to the rail", async () => {
    const pay = vi.fn(async ({ verdict }: { verdict: Verdict }) => ({ tx: "abc", carried: verdict.hash }));
    const outcome = await payWithKyp(kyp, payment("10000000"), pay);
    expect(outcome.outcome).toBe("paid");
    expect(pay).toHaveBeenCalledTimes(1);
    if (outcome.outcome === "paid") expect(outcome.result).toEqual({ tx: "abc", carried: outcome.verdict.hash });
  });

  it("never calls the rail on a hold", async () => {
    const pay = vi.fn();
    const outcome = await payWithKyp(kyp, payment("30000008"), pay);
    expect(outcome).toMatchObject({ outcome: "held", review: expect.any(String) });
    expect(pay).not.toHaveBeenCalled();
  });

  it("never calls the rail on a block", async () => {
    const pay = vi.fn();
    expect((await payWithKyp(kyp, payment("60000000"), pay)).outcome).toBe("blocked");
    expect((await payWithKyp(kyp, payment("10000000", STRANGER_ADDRESS), pay)).outcome).toBe("blocked");
    expect(pay).not.toHaveBeenCalled();
  });

  it("never calls the rail when the evaluator is unreachable", async () => {
    const pay = vi.fn();
    const down = createKypClient({ trustedKeys: [config.key], connect: () => Promise.reject(new Error("down")) });
    expect(await payWithKyp(down, payment("10000000"), pay)).toMatchObject({ outcome: "blocked", code: "EVALUATOR_UNREACHABLE" });
    expect(pay).not.toHaveBeenCalled();
  });

  it("never calls the rail on a verdict for another payment", async () => {
    const verdict = await realVerdict("10000000");
    const pay = vi.fn();
    const lying = clientFor(answering(() => ({ text: JSON.stringify({ decision: "allow", verdict }) })));
    expect((await payWithKyp(lying, payment("40000000"), pay)).outcome).toBe("blocked");
    expect(pay).not.toHaveBeenCalled();
  });

  it("does not report a payment the rail did not complete", async () => {
    const outcome = await payWithKyp(kyp, payment("10000000"), () => {
      throw new Error("facilitator answered 500");
    });
    expect(outcome).toMatchObject({ outcome: "blocked", code: "PAY_FAILED", message: "facilitator answered 500" });
    if (outcome.outcome === "blocked") expect(outcome.verdict).toBeDefined();
  });

  it("does not report a payment when the rail rejects with something that is not an Error", async () => {
    const outcome = await payWithKyp(kyp, payment("10000000"), () => Promise.reject("nope"));
    expect(outcome).toMatchObject({ outcome: "blocked", code: "PAY_FAILED", message: "nope" });
  });

  it("accepts a rail that answers without a promise", async () => {
    expect(await payWithKyp(kyp, payment("10000000"), () => 42)).toMatchObject({ outcome: "paid", result: 42 });
  });
});

describe("x402Payment", () => {
  it("describes a Stellar requirement with CAIP ids and the exact offer", () => {
    const accepted = requirement("10000000");
    expect(x402Payment({ payer: PAYER_ADDRESS, accepted, decimals: 7, context: "coffee" })).toEqual({
      payer: PAYER,
      payee: STORE,
      amount: { value: "10000000", asset: USDC, decimals: 7 },
      rail,
      offer: JSON.stringify(accepted),
      context: "coffee",
    });
  });

  it("leaves a payer that is already CAIP-10 as it is", () => {
    expect(x402Payment({ payer: PAYER, accepted: requirement("1"), decimals: 7 }).payer).toBe(PAYER);
  });

  it("uses erc20 on EVM networks and token on Solana", () => {
    const evm = x402Payment({ payer: "0x1111111111111111111111111111111111111111", accepted: { network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "1000000", payTo: "0x2222222222222222222222222222222222222222" }, decimals: 6 });
    expect(evm.amount.asset).toBe("eip155:8453/erc20:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    expect(evm.payee).toBe("eip155:8453:0x2222222222222222222222222222222222222222");
    const sol = x402Payment({ payer: "A", accepted: { network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: "1", payTo: "B" }, decimals: 6 });
    expect(sol.amount.asset).toContain("/token:");
  });

  it("takes an explicit asset id for a network it does not know", () => {
    const accepted = { network: "cosmos:cosmoshub-4", asset: "uusdc", amount: "1", payTo: "cosmos1abc" };
    expect(() => x402Payment({ payer: "cosmos1def", accepted, decimals: 6 })).toThrow(/assetId/);
    expect(x402Payment({ payer: "cosmos1def", accepted, decimals: 6, assetId: "cosmos:cosmoshub-4/slip44:118" }).amount.asset).toBe("cosmos:cosmoshub-4/slip44:118");
  });

  it.each(["1.5", "-1", "", "1e7", "01", " 1", "0x10", "1,000"])("refuses the amount %j: money is an integer string", (amount) => {
    expect(() => x402Payment({ payer: PAYER_ADDRESS, accepted: requirement(amount), decimals: 7 })).toThrow(/integer/);
  });

  it.each([1.5, -1, Number.NaN])("refuses %s as decimals", (decimals) => {
    expect(() => x402Payment({ payer: PAYER_ADDRESS, accepted: requirement("1"), decimals })).toThrow(/decimals/);
  });

  it("accepts zero and very large amounts without losing a unit", () => {
    expect(x402Payment({ payer: PAYER_ADDRESS, accepted: requirement("0"), decimals: 7 }).amount.value).toBe("0");
    const huge = "123456789012345678901234567890";
    expect(x402Payment({ payer: PAYER_ADDRESS, accepted: requirement(huge), decimals: 7 }).amount.value).toBe(huge);
  });

  it("keeps extra fields of the requirement inside the offer", () => {
    const accepted = { ...requirement("1"), maxTimeoutSeconds: 60, extra: { areFeesSponsored: true } };
    expect(JSON.parse(x402Payment({ payer: PAYER_ADDRESS, accepted, decimals: 7 }).offer!)).toEqual(accepted);
  });
});

describe("withVerdict", () => {
  it("attaches the verdict where a KYP facilitator reads it", async () => {
    const verdict = await realVerdict("10000000");
    const payload = withVerdict({ x402Version: 2, payload: { transaction: "AAAA" } }, verdict);
    expect(readKypVerdict(payload)).toEqual(verdict);
  });

  it("keeps the other extensions and does not change the payload it was given", async () => {
    const verdict = await realVerdict("10000000");
    const original = { x402Version: 2, extensions: { discovery: { info: {}, schema: {} } } };
    const payload = withVerdict(original, verdict);
    expect(Object.keys(payload.extensions)).toEqual(["discovery", "kyp"]);
    expect(Object.keys(original.extensions)).toEqual(["discovery"]);
  });
});
