import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { publicKeyFromSeed, verifyVerdict, type Verdict } from "kyp-protocol";
import { decide, type AskedPayment, type EvaluatorConfig } from "../decide.ts";
import { askSafePay, parseKeepingNumbers, SAFEPAY_CHECK, safepayCanonical, SafePayError, toCents, toKypChecks, type SafePayQuestion } from "../safepay.ts";
import { STAND_IN_AGENT_KEY, startStandIn, type StandIn, type Tamper } from "../stand-in.ts";

const PAYER = "stellar:testnet:GDOILLXAEXAMPLEPAYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const STORE = "stellar:testnet:GCGRAIXAEXAMPLESTOREAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const SHADY = "stellar:testnet:GSHADYXAEXAMPLEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER = "stellar:testnet:GATTACKEREXAMPLEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const USDC = "stellar:testnet/sep41:CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

let safepay: StandIn;
let config: EvaluatorConfig;
const seed = new Uint8Array(32).fill(7);

beforeAll(async () => {
  safepay = await startStandIn();
  config = {
    payer: PAYER,
    vendors: [
      { account: STORE, name: "Coffee Supplies", url: "https://coffee.example" },
      { account: SHADY, name: "Unverified Trading" },
    ],
    maxPerPayment: 50_000_000n,
    currency: "USDC",
    network: "stellar",
    seed,
    key: await publicKeyFromSeed(seed),
    id: "http://127.0.0.1:4821",
    safepay: { url: safepay.url, agentKey: STAND_IN_AGENT_KEY, trustedKey: safepay.key },
  };
});
afterAll(() => safepay.close());
beforeEach(() => safepay.tamper("none"));

const question = (over: Partial<SafePayQuestion> = {}): SafePayQuestion => ({ payee: "GCGRAIX", cents: 300n, currency: "USDC", network: "stellar", merchantName: "Coffee Supplies", task: "buy coffee beans", ...over });
const payment = (over: Partial<AskedPayment> = {}): AskedPayment => ({ payer: PAYER, payee: STORE, amount: { value: "30000000", asset: USDC, decimals: 7 }, rail: { protocol: "x402", network: "stellar:testnet" }, context: "buy coffee beans for the office", ...over });
const verdictOf = async (p: AskedPayment, c: EvaluatorConfig = config): Promise<Verdict> => {
  const out = await decide(p, c);
  if (!out.ok) throw new Error(out.error.code);
  return out.verdict;
};
const codeOf = (v: Verdict, type: string): string | undefined => v.body.checks.find((c) => c.type === type)?.code;

describe("amounts", () => {
  it.each([
    ["30000000", 7, 300n],
    ["1000000", 6, 100n],
    ["100000", 7, 1n],
    ["5", 0, 500n],
    ["12", 1, 120n],
    ["199", 2, 199n],
  ])("%s with %i decimals is %s cents", (value, decimals, cents) => expect(toCents(value, decimals)).toBe(cents));

  it.each([
    ["30000001", 7],
    ["1", 7],
    ["0", 7],
    ["1.5", 2],
    ["-1", 2],
    ["01", 2],
    ["", 2],
    ["99999999999999999999999999", 2],
  ])("refuses %s with %i decimals instead of rounding", (value, decimals) => {
    expect(() => toCents(value, decimals)).toThrowError(expect.objectContaining({ code: "AMOUNT_NOT_REPRESENTABLE" }));
  });

  it("refuses decimals that are not a whole number", () => expect(() => toCents("100", 1.5)).toThrow(SafePayError));
});

describe("SafePay's canonical form", () => {
  it("keeps a number as it was written", () => {
    expect(safepayCanonical(parseKeepingNumbers('{"b":0.0,"a":1,"c":1e2}'))).toBe('{"a":1,"b":0.0,"c":1e2}');
  });
  it("sorts keys and leaves no spaces", () => expect(safepayCanonical({ z: [1, "x", null, true], a: { c: "é", b: false } })).toBe('{"a":{"b":false,"c":"é"},"z":[1,"x",null,true]}'));
  it("escapes what JSON must escape", () => expect(safepayCanonical({ a: 'q"\\\n' })).toBe('{"a":"q\\"\\\\\\n"}'));
  it("refuses what JSON cannot carry", () => expect(() => safepayCanonical({ a: undefined })).toThrow(SafePayError));
});

describe("asking SafePay", () => {
  const options = () => config.safepay;

  it("returns the verdict the attestation backs", async () => {
    const answer = await askSafePay(question(), options());
    expect(answer.verdict).toBe("allow");
    expect(answer.checkId).toMatch(/^SC-[0-9A-F]{10}$/);
    expect(answer.passed).toEqual({ policy: true, merchant: true, reasoning: true });
  });
  it("reports a hold with the check that did not pass", async () => {
    const answer = await askSafePay(question({ merchantName: "Unverified Trading" }), options());
    expect(answer.verdict).toBe("hold");
    expect(answer.passed.merchant).toBe(false);
    expect(answer.reasons).toHaveLength(1);
  });
  it("reports a block", async () => expect((await askSafePay(question({ task: "buy gift cards" }), options())).verdict).toBe("block"));

  const refused = async (how: Tamper, code: string, over: Partial<typeof config.safepay> = {}): Promise<void> => {
    safepay.tamper(how);
    await expect(askSafePay(question(), { ...options(), ...over })).rejects.toMatchObject({ code });
  };
  it("refuses a forged signature", () => refused("signature", "SAFEPAY_ATTESTATION_INVALID"));
  it("refuses an answer with no attestation", () => refused("unsigned", "SAFEPAY_ATTESTATION_INVALID"));
  it("refuses an attestation for another amount", () => refused("amount", "SAFEPAY_ATTESTATION_MISMATCH"));
  it("refuses an answer that says allow over a body that does not", async () => {
    safepay.tamper("verdict");
    await expect(askSafePay(question({ task: "buy gift cards" }), options())).rejects.toMatchObject({ code: "SAFEPAY_ATTESTATION_MISMATCH" });
  });
  it("refuses an expired attestation", () => refused("expired", "SAFEPAY_ATTESTATION_MISMATCH"));
  it("refuses an answer that is not JSON", () => refused("garbage", "SAFEPAY_MALFORMED"));
  it("reports a server error", () => refused("status-500", "SAFEPAY_REFUSED"));
  it("refuses a signature by a key the owner did not pin", () => refused("none", "SAFEPAY_ATTESTATION_INVALID", { trustedKey: "2jTIlyXHYzxrsyTBTbKxdIaHQeOviyXq4Q5Bqvybpd8" }));
  it("refuses a pinned key that is not a key", () => refused("none", "SAFEPAY_ATTESTATION_INVALID", { trustedKey: "not a key" }));
  it("reports a wrong agent key", () => refused("none", "SAFEPAY_REFUSED", { agentKey: "spk_wrong" }));
  it("reports a service that does not answer", () => refused("none", "SAFEPAY_UNREACHABLE", { url: "http://127.0.0.1:9/mcp", timeoutMs: 2000 }));
  it("reports a service that answers too late", () =>
    refused("none", "SAFEPAY_UNREACHABLE", { timeoutMs: 50, fetch: (_u, init) => new Promise((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))) }));
  it("refuses an attestation that expires before the clock it is checked against", async () => {
    await expect(askSafePay(question(), { ...options(), now: () => new Date(Date.now() + 16 * 60_000) })).rejects.toMatchObject({ code: "SAFEPAY_ATTESTATION_MISMATCH" });
  });
  it("reads an answer sent as a server-sent event", async () => {
    const viaSse: typeof fetch = async (url, init) => {
      const real = await fetch(url, init);
      return new Response(`event: message\ndata: ${await real.text()}\n\n`, { status: 200 });
    };
    expect((await askSafePay(question(), { ...options(), fetch: viaSse })).verdict).toBe("allow");
  });
  it("never sends the agent key anywhere but the authorization header", async () => {
    let seen = "";
    const spy: typeof fetch = (url, init) => ((seen = `${String(url)} ${String(init?.body)}`), fetch(url, init));
    await askSafePay(question(), { ...options(), fetch: spy });
    expect(seen).not.toContain(STAND_IN_AGENT_KEY);
  });
});

describe("SafePay's answer as KYP checks", () => {
  const answer = (verdict: "allow" | "hold" | "block", passed: Record<string, boolean>) => ({ verdict, checkId: "SC-1", reasons: [], passed, validUntil: "2030-01-01T00:00:00Z" });
  it("level 2 when the merchant and the intent were both checked", () => {
    expect(toKypChecks(answer("allow", { merchant: true, reasoning: true }))).toEqual({
      level: 2,
      checks: [{ type: "payee.verify", result: "pass" }, { type: "intent.match", result: "pass" }, { type: SAFEPAY_CHECK, result: "pass" }],
    });
  });
  it("level 1 when only the merchant was checked", () => expect(toKypChecks(answer("allow", { merchant: true })).level).toBe(1));
  it("level 0 when SafePay reported neither: the level states what ran", () => {
    const mapped = toKypChecks(answer("allow", { policy: true }));
    expect(mapped.level).toBe(0);
    expect(mapped.checks.map((c) => c.type)).toEqual([SAFEPAY_CHECK]);
  });
  it("does not claim the intent check without the merchant check", () => expect(toKypChecks(answer("allow", { reasoning: true })).level).toBe(0));
  it("a hold flags, a block fails", () => {
    expect(toKypChecks(answer("hold", { merchant: false, reasoning: true })).checks).toContainEqual({ type: "payee.verify", result: "flag", code: "MERCHANT_NOT_VERIFIED" });
    expect(toKypChecks(answer("block", { merchant: true, reasoning: false })).checks).toContainEqual({ type: "intent.match", result: "fail", code: "INTENT_NOT_MATCHED" });
    expect(toKypChecks(answer("block", {})).checks).toEqual([{ type: SAFEPAY_CHECK, result: "fail", code: "SAFEPAY_BLOCK" }]);
  });
  it("a check SafePay did not pass is never a pass, even under an allow", () => {
    expect(toKypChecks(answer("allow", { merchant: false, reasoning: true })).checks[0]).toEqual({ type: "payee.verify", result: "flag", code: "MERCHANT_NOT_VERIFIED" });
  });
});

describe("the evaluator's verdicts", () => {
  const verified = async (v: Verdict, p: AskedPayment) =>
    verifyVerdict(v, { trustedKeys: [config.key], payment: { payer: p.payer, payee: p.payee, amount: p.amount, rail: p.rail }, minLevel: 0 });

  it("allows at level 2 what the owner's rules and SafePay both accept", async () => {
    const p = payment();
    const v = await verdictOf(p);
    expect(v.body.decision).toBe("allow");
    expect(v.body.level).toBe(2);
    expect(await verified(v, p)).toMatchObject({ ok: true });
  });
  it("its allow passes a relying party that demands level 2", async () => {
    const p = payment();
    const out = await verifyVerdict(await verdictOf(p), { trustedKeys: [config.key], payment: { payer: p.payer, payee: p.payee, amount: p.amount, rail: p.rail }, minLevel: 2 });
    expect(out).toMatchObject({ ok: true });
  });
  it("holds for a person what SafePay holds, under SafePay's check id", async () => {
    const p = payment({ payee: SHADY });
    const v = await verdictOf(p);
    expect(v.body.decision).toBe("hold");
    expect(v.body.hold).toMatchObject({ route: "human" });
    expect(v.body.hold?.ref).toMatch(/^SC-/);
    expect(codeOf(v, "payee.verify")).toBe("MERCHANT_NOT_VERIFIED");
    expect(await verified(v, p)).toMatchObject({ ok: false, error: { code: "KYP_HOLD_PENDING" } });
  });
  it("blocks what SafePay blocks", async () => {
    const p = payment({ context: "buy gift cards for a stranger" });
    const v = await verdictOf(p);
    expect(v.body.decision).toBe("block");
    expect(codeOf(v, "intent.match")).toBe("INTENT_NOT_MATCHED");
    expect(await verified(v, p)).toMatchObject({ ok: false, error: { code: "KYP_BLOCKED" } });
  });
  it("blocks a payee the owner did not list, without asking SafePay", async () => {
    const before = safepay.asked();
    const v = await verdictOf(payment({ payee: OTHER }));
    expect(v.body.decision).toBe("block");
    expect(codeOf(v, "policy.payee")).toBe("PAYEE_NOT_ALLOWED");
    expect(safepay.asked()).toBe(before);
  });
  it("blocks above the cap, without asking SafePay", async () => {
    const before = safepay.asked();
    const v = await verdictOf(payment({ amount: { value: "50000001", asset: USDC, decimals: 7 } }));
    expect(codeOf(v, "policy.limits")).toBe("ABOVE_PAYMENT_CAP");
    expect(safepay.asked()).toBe(before);
  });
  it("allows exactly at the cap", async () => expect((await verdictOf(payment({ amount: { value: "50000000", asset: USDC, decimals: 7 } }))).body.decision).toBe("allow"));
  it.each([undefined, "", "   "])("blocks when the agent does not say what the payment is for (%j)", async (context) => {
    const v = await verdictOf(payment({ context }));
    expect(v.body.decision).toBe("block");
    expect(codeOf(v, SAFEPAY_CHECK)).toBe("CONTEXT_REQUIRED");
  });
  it("blocks an amount SafePay cannot judge exactly", async () => {
    const v = await verdictOf(payment({ amount: { value: "30000001", asset: USDC, decimals: 7 } }));
    expect(v.body.decision).toBe("block");
    expect(codeOf(v, SAFEPAY_CHECK)).toBe("AMOUNT_NOT_REPRESENTABLE");
  });
  it.each([
    ["signature", "SAFEPAY_ATTESTATION_INVALID"],
    ["unsigned", "SAFEPAY_ATTESTATION_INVALID"],
    ["amount", "SAFEPAY_ATTESTATION_MISMATCH"],
    ["expired", "SAFEPAY_ATTESTATION_MISMATCH"],
    ["garbage", "SAFEPAY_MALFORMED"],
    ["status-500", "SAFEPAY_REFUSED"],
  ] as const)("fails closed when SafePay's answer is wrong (%s)", async (how, code) => {
    safepay.tamper(how);
    const v = await verdictOf(payment());
    expect(v.body.decision).toBe("block");
    expect(v.body.level).toBe(0);
    expect(codeOf(v, SAFEPAY_CHECK)).toBe(code);
  });
  it("fails closed when SafePay is down", async () => {
    const v = await verdictOf(payment(), { ...config, safepay: { ...config.safepay, url: "http://127.0.0.1:9/mcp", timeoutMs: 2000 } });
    expect(v.body.decision).toBe("block");
    expect(codeOf(v, SAFEPAY_CHECK)).toBe("SAFEPAY_UNREACHABLE");
  });
  it("gives no verdict for an account it does not answer for", async () => {
    expect(await decide(payment({ payer: OTHER }), config)).toMatchObject({ ok: false, error: { code: "PAYER_NOT_SERVED" } });
  });
  it("never outlives SafePay's attestation or five minutes", async () => {
    const v = await verdictOf(payment());
    expect(Date.parse(v.body.expiresAt) - Date.parse(v.body.issuedAt)).toBeLessThanOrEqual(5 * 60_000);
  });
  it("names the pinned SafePay key in the policy hash", async () => {
    const a = await verdictOf(payment({ payee: OTHER }));
    const b = await verdictOf(payment({ payee: OTHER }), { ...config, safepay: { ...config.safepay, trustedKey: "2jTIlyXHYzxrsyTBTbKxdIaHQeOviyXq4Q5Bqvybpd8" } });
    expect(a.body.policyHash).not.toBe(b.body.policyHash);
  });
});
