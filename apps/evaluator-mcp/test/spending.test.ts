import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publicKeyFromSeed, verifyVerdict } from "kyp-protocol";
import { beforeEach, describe, expect, it } from "vitest";
import { checkPayment, type EvaluatorConfig } from "../src/check.ts";
import { parsePolicy, PolicyError } from "../src/policy.ts";
import { decide, memoryReviews, type ReviewStore } from "../src/reviews.ts";
import { fileSpending, memorySpending, utcDay, type SpendStore } from "../src/spending.ts";

const USDC = "stellar:testnet/sep41:CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const EURC = "stellar:testnet/sep41:CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ";
const PAYER = "stellar:testnet:CBKNBZEI5VNJAJNARNRXI7RX6GKBGSF7NWLZTXBKAGDYAHCC27PH7OSL";
const OTHER_PAYER = "stellar:testnet:CCGX3BPS4KODMCTQM7LU2PHHUI4RWVTRRIETFQFGOKU6IWNMP67YZUKX";
const STORE = "stellar:testnet:GDQ6OAYCKEAFLFKGWI45PC4Q6HPNFCZBZLIZYTELC3BHQ3WSB6RQEMJT";
const rail = { protocol: "x402", network: "stellar:testnet" };
// 5 per payment, a person above 2, 6 per day. EURC has a cap and no daily budget.
const policyOf = (usdc: Record<string, unknown> = {}): string =>
  JSON.stringify({
    payers: [PAYER, OTHER_PAYER],
    rails: [rail],
    assets: [
      { asset: USDC, decimals: 7, cap: "50000000", reviewAbove: "20000000", dailyBudget: "60000000", ...usdc },
      { asset: EURC, decimals: 7, cap: "50000000" },
    ],
    payees: [STORE],
  });
const ask = (value: string, extra: Record<string, unknown> = {}) => ({ payer: PAYER, payee: STORE, amount: { value, asset: USDC, decimals: 7 }, rail, ...extra });
const limits = (verdict: { body: { checks: { type: string; result: string; code?: string }[] } }) => verdict.body.checks.find((c) => c.type === "policy.limits");

let config: EvaluatorConfig;
let reviews: ReviewStore;
let spending: SpendStore;
let clock: Date;

beforeEach(async () => {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const policyText = policyOf();
  reviews = memoryReviews();
  spending = memorySpending();
  clock = new Date("2026-12-25T12:00:00Z");
  config = { policy: parsePolicy(policyText), policyText, seed, key: await publicKeyFromSeed(seed), id: "https://evaluator.test", reviews, spending, now: () => clock };
});

describe("the policy file", () => {
  it("reads a daily budget as an integer written as a string", () => {
    expect(parsePolicy(policyOf()).assets[0]!.dailyBudget).toBe(60000000n);
    expect(parsePolicy(policyOf()).assets[1]!.dailyBudget).toBeUndefined();
  });
  it("refuses a daily budget that is a number, a fraction or negative", () => {
    for (const dailyBudget of [60000000, "6.5", "-1", "", null]) {
      expect(() => parsePolicy(policyOf({ dailyBudget }))).toThrow(PolicyError);
    }
  });
  it("refuses a daily budget below the cap: a payment at the cap could never pass", () => {
    expect(() => parsePolicy(policyOf({ dailyBudget: "49999999" }))).toThrow(/below its cap/);
    expect(parsePolicy(policyOf({ dailyBudget: "50000000" })).assets[0]!.dailyBudget).toBe(50000000n);
  });
  it("refuses a field it does not know inside an asset rule", () => {
    expect(() => parsePolicy(policyOf({ weeklyBudget: "1" }))).toThrow(/unknown field weeklyBudget/);
  });
});

describe("a daily budget", () => {
  it("allows payments until the day's total would pass the budget, then leaves the next one to the owner", async () => {
    expect((await checkPayment(ask("20000000"), config)).body.decision).toBe("allow");
    expect((await checkPayment(ask("20000000"), config)).body.decision).toBe("allow");
    expect((await checkPayment(ask("20000000"), config)).body.decision).toBe("allow");
    const over = await checkPayment(ask("10000000"), config);
    expect(over.body.decision).toBe("hold");
    expect(over.body.hold).toMatchObject({ route: "human" });
    expect(limits(over)).toEqual({ type: "policy.limits", result: "flag", code: "ABOVE_DAILY_BUDGET" });
    expect(spending.spent(PAYER, USDC, "2026-12-25")).toBe(60000000n);
    expect(reviews.list()).toMatchObject([{ status: "pending", reason: "ABOVE_DAILY_BUDGET" }]);
  });

  it("signs a hold that verifies and that no relying party takes for an allow", async () => {
    await checkPayment(ask("20000000"), config);
    await checkPayment(ask("20000000"), config);
    await checkPayment(ask("20000000"), config);
    const over = await checkPayment(ask("1"), config);
    const answer = await verifyVerdict(over, { trustedKeys: [config.key], payment: { payer: PAYER, payee: STORE, amount: { value: "1", asset: USDC, decimals: 7 }, rail }, now: clock });
    expect(answer).toMatchObject({ ok: false, error: { code: "KYP_HOLD_PENDING" } });
  });

  it("lets a payment reach the budget exactly and holds one unit more", async () => {
    await checkPayment(ask("20000000"), config);
    await checkPayment(ask("20000000"), config);
    expect((await checkPayment(ask("20000001"), config)).body.decision).toBe("hold");
    expect((await checkPayment(ask("20000000"), config)).body.decision).toBe("allow");
    expect((await checkPayment(ask("1"), config)).body.decision).toBe("hold");
  });

  it("does not count a blocked payment", async () => {
    await checkPayment(ask("20000000"), config);
    expect((await checkPayment(ask("80000000"), config)).body.decision).toBe("block");
    expect((await checkPayment(ask("20000000", { payee: "stellar:testnet:GATTACKER" }), config)).body.decision).toBe("block");
    expect(spending.spent(PAYER, USDC, "2026-12-25")).toBe(20000000n);
  });

  it("starts again at zero on the next UTC day", async () => {
    for (let i = 0; i < 3; i++) await checkPayment(ask("20000000"), config);
    clock = new Date("2026-12-25T23:59:59Z");
    expect((await checkPayment(ask("10000000"), config)).body.decision).toBe("hold");
    clock = new Date("2026-12-26T00:00:00Z");
    expect((await checkPayment(ask("10000000"), config)).body.decision).toBe("allow");
    expect(spending.spent(PAYER, USDC, "2026-12-26")).toBe(10000000n);
  });

  it("keeps one tally per payer and per asset", async () => {
    for (let i = 0; i < 3; i++) await checkPayment(ask("20000000"), config);
    expect((await checkPayment(ask("20000000", { payer: OTHER_PAYER }), config)).body.decision).toBe("allow");
    expect((await checkPayment(ask("1"), config)).body.decision).toBe("hold");
  });

  it("leaves an asset without a daily budget unlimited by day", async () => {
    const eurc = (value: string) => ({ payer: PAYER, payee: STORE, amount: { value, asset: EURC, decimals: 7 }, rail });
    for (let i = 0; i < 5; i++) expect((await checkPayment(eurc("50000000"), config)).body.decision).toBe("allow");
    expect(spending.spent(PAYER, EURC, "2026-12-25")).toBe(0n);
  });

  it("fits two questions that arrive together into what is left, never both", async () => {
    await checkPayment(ask("20000000"), config);
    await checkPayment(ask("20000000"), config);
    const [a, b] = await Promise.all([checkPayment(ask("20000000"), config), checkPayment(ask("20000000"), config)]);
    expect([a.body.decision, b.body.decision].sort()).toEqual(["allow", "hold"]);
    expect(spending.spent(PAYER, USDC, "2026-12-25")).toBe(60000000n);
  });

  it("gives the budget back when the verdict could not be signed", async () => {
    const broken = { ...config, seed: new Uint8Array(3) };
    await expect(checkPayment(ask("20000000"), broken)).rejects.toBeDefined();
    expect(spending.spent(PAYER, USDC, "2026-12-25")).toBe(0n);
  });

  it("keeps a tally of its own when it was given no store", async () => {
    const { spending: _, ...bare } = config;
    for (let i = 0; i < 3; i++) expect((await checkPayment(ask("20000000"), bare)).body.decision).toBe("allow");
    expect((await checkPayment(ask("1"), bare)).body.decision).toBe("hold");
  });
});

describe("a daily budget and a payment held for the owner", () => {
  it("reserves nothing for a hold, and counts it when the owner's approval turns into an allow", async () => {
    const hold = await checkPayment(ask("30000000"), config);
    expect(hold.body.decision).toBe("hold");
    expect(spending.spent(PAYER, USDC, "2026-12-25")).toBe(0n);
    decide(reviews, hold.body.hold!.ref, "approved", clock);
    expect((await checkPayment(ask("30000000", { review: hold.body.hold!.ref }), config)).body.decision).toBe("allow");
    expect(spending.spent(PAYER, USDC, "2026-12-25")).toBe(30000000n);
  });

  it("holds a small payment that no longer fits in the day, and says why", async () => {
    for (let i = 0; i < 3; i++) await checkPayment(ask("20000000"), config);
    const small = await checkPayment(ask("5000000"), config);
    expect(small.body.decision).toBe("hold");
    expect(limits(small)?.code).toBe("ABOVE_DAILY_BUDGET");
    expect(reviews.get(small.body.hold!.ref)).toMatchObject({ status: "pending", reason: "ABOVE_DAILY_BUDGET" });
  });

  it("records the review threshold as the reason when that is what held the payment", async () => {
    const hold = await checkPayment(ask("30000000"), config);
    expect(reviews.get(hold.body.hold!.ref)!.reason).toBe("ABOVE_REVIEW_THRESHOLD");
  });

  it("lets the owner's approval carry a payment past the budget, once, and counts it", async () => {
    for (let i = 0; i < 3; i++) await checkPayment(ask("20000000"), config);
    const hold = await checkPayment(ask("10000000"), config);
    const ref = hold.body.hold!.ref;
    decide(reviews, ref, "approved", clock);
    const allowed = await checkPayment(ask("10000000", { review: ref }), config);
    expect(allowed.body.decision).toBe("allow");
    expect(allowed.body.supersedes).toBe(hold.hash);
    expect(limits(allowed)).toEqual({ type: "policy.limits", result: "flag", code: "ABOVE_DAILY_BUDGET" });
    expect(allowed.body.checks.find((c) => c.type === "human.review")).toEqual({ type: "human.review", result: "pass" });
    expect(spending.spent(PAYER, USDC, "2026-12-25")).toBe(70000000n);
    expect((await checkPayment(ask("10000000", { review: ref }), config)).body.decision).toBe("block");
    expect((await checkPayment(ask("1"), config)).body.decision).toBe("hold");
  });

  it("blocks a payment the owner rejected, and does not count it", async () => {
    for (let i = 0; i < 3; i++) await checkPayment(ask("20000000"), config);
    const hold = await checkPayment(ask("10000000"), config);
    decide(reviews, hold.body.hold!.ref, "rejected", clock);
    expect((await checkPayment(ask("10000000", { review: hold.body.hold!.ref }), config)).body.decision).toBe("block");
    expect(spending.spent(PAYER, USDC, "2026-12-25")).toBe(60000000n);
  });

  it("uses an approval given earlier even if the day filled up in between", async () => {
    const hold = await checkPayment(ask("30000000"), config);
    const ref = hold.body.hold!.ref;
    decide(reviews, ref, "approved", clock);
    await checkPayment(ask("20000000"), config);
    await checkPayment(ask("20000000"), config);
    expect((await checkPayment(ask("30000000", { review: ref }), config)).body.decision).toBe("allow");
    expect(reviews.get(ref)!.status).toBe("used");
    expect(spending.spent(PAYER, USDC, "2026-12-25")).toBe(70000000n);
  });

  it("still blocks what the policy blocks, whatever the budget says", async () => {
    for (let i = 0; i < 3; i++) await checkPayment(ask("20000000"), config);
    const tooBig = await checkPayment(ask("80000000"), config);
    expect(tooBig.body.decision).toBe("block");
    expect(limits(tooBig)?.code).toBe("ABOVE_PAYMENT_CAP");
  });

  it("makes a hold final when the evaluator keeps no reviews", async () => {
    const { reviews: _, ...bare } = config;
    for (let i = 0; i < 3; i++) await checkPayment(ask("20000000"), bare);
    const hold = await checkPayment(ask("1"), bare);
    expect(hold.body.decision).toBe("hold");
    await expect(checkPayment(ask("1", { review: hold.body.hold!.ref }), bare)).rejects.toMatchObject({ code: "REVIEW_UNSUPPORTED" });
  });
});

describe("the tally kept in a file", () => {
  it("survives a restart and is shared by two evaluators on the same file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kyp-spending-"));
    try {
      const file = join(dir, "spending.json");
      const first = { ...config, spending: fileSpending(file) };
      await checkPayment(ask("20000000"), first);
      await checkPayment(ask("20000000"), first);
      const second = { ...config, spending: fileSpending(file) };
      expect((await checkPayment(ask("20000000"), second)).body.decision).toBe("allow");
      expect((await checkPayment(ask("1"), first)).body.decision).toBe("hold");
      expect(fileSpending(file).spent(PAYER, USDC, "2026-12-25")).toBe(60000000n);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("drops earlier days when it writes a new one, and writes amounts as strings", () => {
    const dir = mkdtempSync(join(tmpdir(), "kyp-spending-"));
    try {
      const file = join(dir, "spending.json");
      const store = fileSpending(file);
      store.record(PAYER, USDC, "2026-12-24", 5n);
      store.record(PAYER, USDC, "2026-12-25", 7n);
      expect(store.spent(PAYER, USDC, "2026-12-24")).toBe(0n);
      expect(store.spent(PAYER, USDC, "2026-12-25")).toBe(7n);
      expect(Object.values(JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)).toEqual(["7"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names the UTC day, whatever the local time zone", () => {
    expect(utcDay(Date.parse("2026-12-25T23:59:59.999Z"))).toBe("2026-12-25");
    expect(utcDay(Date.parse("2026-12-26T00:00:00.000Z"))).toBe("2026-12-26");
    expect(utcDay(Date.parse("2026-12-25T22:30:00-03:00"))).toBe("2026-12-26");
  });
});
