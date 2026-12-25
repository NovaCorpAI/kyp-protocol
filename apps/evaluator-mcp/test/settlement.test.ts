import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publicKeyFromSeed } from "kyp-protocol";
import { beforeEach, describe, expect, it } from "vitest";
import { checkPayment, type EvaluatorConfig } from "../src/check.ts";
import { parsePolicy } from "../src/policy.ts";
import { decide, memoryReviews, type ReviewStore } from "../src/reviews.ts";
import { fileAllowances, memoryAllowances, reconcile, stellarSettlementProbe, type Allowance, type AllowanceStore, type SettlementProbe } from "../src/settlement.ts";
import { memorySpending, type SpendStore } from "../src/spending.ts";

const USDC = "stellar:testnet/sep41:CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const PAYER = "stellar:testnet:CBKNBZEI5VNJAJNARNRXI7RX6GKBGSF7NWLZTXBKAGDYAHCC27PH7OSL";
const STORE = "stellar:testnet:GDQ6OAYCKEAFLFKGWI45PC4Q6HPNFCZBZLIZYTELC3BHQ3WSB6RQEMJT";
const rail = { protocol: "x402", network: "stellar:testnet" };
// 5 per payment, 6 per day, verdicts valid for 5 minutes.
const policyText = JSON.stringify({ payers: [PAYER], rails: [rail], assets: [{ asset: USDC, decimals: 7, cap: "50000000", dailyBudget: "60000000" }], payees: [STORE] });
const ask = (value: string, extra: Record<string, unknown> = {}) => ({ payer: PAYER, payee: STORE, amount: { value, asset: USDC, decimals: 7 }, rail, ...extra });
const DAY = "2026-12-25";

let config: EvaluatorConfig;
let spending: SpendStore;
let allowances: AllowanceStore;
let reviews: ReviewStore;
let clock: Date;
/** Transfers the pretend ledger holds: id and amount. */
let ledger: { id: string; amount: string }[];
let asked: Allowance[];
let down: boolean;
let events: Record<string, unknown>[];
const later = (minutes: number): void => void (clock = new Date(clock.getTime() + minutes * 60_000));

const probe: SettlementProbe = async (allowance, claimed) => {
  asked.push(allowance);
  if (down) throw new Error("rpc unreachable");
  return ledger.find((t) => t.amount === allowance.amount && !claimed.has(t.id))?.id;
};

beforeEach(async () => {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  spending = memorySpending();
  allowances = memoryAllowances();
  reviews = memoryReviews();
  clock = new Date("2026-12-25T12:00:00Z");
  ledger = [];
  asked = [];
  down = false;
  events = [];
  config = {
    policy: parsePolicy(policyText),
    policyText,
    seed,
    key: await publicKeyFromSeed(seed),
    id: "https://evaluator.test",
    ttlMinutes: 5,
    spending,
    reviews,
    settlement: { probe, allowances },
    now: () => clock,
    log: (event) => void events.push(event),
  };
});

describe("an allowance that was never paid", () => {
  it("counts while its verdict can still be used, and through the grace after it", async () => {
    const allowed = await checkPayment(ask("40000000"), config);
    expect(allowances.list()).toMatchObject([{ verdict: allowed.hash, amount: "40000000", day: DAY, issuedAt: allowed.body.issuedAt, expiresAt: allowed.body.expiresAt }]);
    later(4);
    expect((await checkPayment(ask("30000000"), config)).body.decision).toBe("hold");
    later(1.5); // expired 30 s ago: inside the grace
    expect((await checkPayment(ask("30000000"), config)).body.decision).toBe("hold");
    expect(asked).toHaveLength(0);
    expect(spending.spent(PAYER, USDC, DAY)).toBe(40000000n);
  });

  it("goes back to the day's budget once the ledger shows nobody paid it", async () => {
    const unused = await checkPayment(ask("40000000"), config);
    later(7);
    const next = await checkPayment(ask("30000000"), config);
    expect(next.body.decision).toBe("allow");
    expect(spending.spent(PAYER, USDC, DAY)).toBe(30000000n);
    expect(allowances.list().map((a) => a.verdict)).toEqual([next.hash]);
    expect(events).toContainEqual({ process: "evaluator-mcp", event: "allowance.released", verdict: unused.hash, amount: "40000000" });
  });

  it("is given back once, even when two questions arrive together", async () => {
    await checkPayment(ask("40000000"), config);
    later(7);
    const [a, b] = await Promise.all([checkPayment(ask("30000000"), config), checkPayment(ask("30000000"), config)]);
    expect([a.body.decision, b.body.decision]).toEqual(["allow", "allow"]);
    expect(spending.spent(PAYER, USDC, DAY)).toBe(60000000n);
    expect((await checkPayment(ask("1"), config)).body.decision).toBe("hold");
  });

  it("of an earlier day is forgotten without touching today's tally", async () => {
    clock = new Date("2026-12-25T23:58:00Z");
    await checkPayment(ask("40000000"), config);
    clock = new Date("2026-12-26T00:10:00Z");
    expect((await checkPayment(ask("50000000"), config)).body.decision).toBe("allow");
    expect(spending.spent(PAYER, USDC, "2026-12-26")).toBe(50000000n);
    expect(spending.spent(PAYER, USDC, DAY)).toBe(40000000n);
    expect(allowances.list()).toHaveLength(1);
  });
});

describe("an allowance that was paid", () => {
  it("stays counted, and remembers the transfer that paid it", async () => {
    const paid = await checkPayment(ask("40000000"), config);
    ledger.push({ id: "t-1", amount: "40000000" });
    later(7);
    expect((await checkPayment(ask("30000000"), config)).body.decision).toBe("hold");
    expect(spending.spent(PAYER, USDC, DAY)).toBe(40000000n);
    expect(allowances.list()).toMatchObject([{ verdict: paid.hash, transfer: "t-1" }]);
    expect(events).toContainEqual({ process: "evaluator-mcp", event: "allowance.settled", verdict: paid.hash, amount: "40000000" });
    // It is not looked up again.
    asked = [];
    await checkPayment(ask("1"), config);
    expect(asked).toHaveLength(0);
  });

  it("cannot be paid by a transfer that already paid another", async () => {
    await checkPayment(ask("20000000"), config);
    await checkPayment(ask("20000000"), config);
    ledger.push({ id: "t-1", amount: "20000000" }); // one transfer, two allowances of the same amount
    later(7);
    await checkPayment(ask("1"), config);
    expect(allowances.list().filter((a) => a.transfer === "t-1")).toHaveLength(1);
    expect(spending.spent(PAYER, USDC, DAY)).toBe(20000001n);
  });

  it("is told apart from an unpaid one of another amount", async () => {
    await checkPayment(ask("20000000"), config);
    await checkPayment(ask("10000000"), config);
    ledger.push({ id: "t-1", amount: "10000000" });
    later(7);
    await checkPayment(ask("1"), config);
    expect(spending.spent(PAYER, USDC, DAY)).toBe(10000001n);
  });
});

describe("when the ledger cannot be asked", () => {
  it("keeps counting the allowance, and asks again next time", async () => {
    const allowed = await checkPayment(ask("40000000"), config);
    down = true;
    later(7);
    expect((await checkPayment(ask("30000000"), config)).body.decision).toBe("hold");
    expect(spending.spent(PAYER, USDC, DAY)).toBe(40000000n);
    expect(events).toContainEqual({ process: "evaluator-mcp", event: "allowance.unknown", verdict: allowed.hash, amount: "40000000" });
    down = false;
    expect((await checkPayment(ask("30000000"), config)).body.decision).toBe("allow");
    expect(spending.spent(PAYER, USDC, DAY)).toBe(30000000n);
  });
});

describe("what is and is not remembered", () => {
  it("records nothing for a hold or a block", async () => {
    await checkPayment(ask("60000000"), config); // above the cap
    await checkPayment(ask("40000000"), config);
    await checkPayment(ask("40000000"), config); // over the day: held
    expect(allowances.list()).toHaveLength(1);
  });

  it("records the allow the owner's approval produced, and gives it back like any other", async () => {
    await checkPayment(ask("40000000"), config);
    ledger.push({ id: "t-1", amount: "40000000" });
    const hold = await checkPayment(ask("30000000"), config);
    decide(reviews, hold.body.hold!.ref, "approved", clock);
    const approved = await checkPayment(ask("30000000", { review: hold.body.hold!.ref }), config);
    expect(approved.body.decision).toBe("allow");
    expect(spending.spent(PAYER, USDC, DAY)).toBe(70000000n);
    later(7); // the approved payment was never made
    expect((await checkPayment(ask("20000000"), config)).body.decision).toBe("allow");
    expect(spending.spent(PAYER, USDC, DAY)).toBe(60000000n);
  });

  it("does nothing without a settlement check: what was allowed stays counted", async () => {
    const { settlement: _, ...plain } = config;
    await checkPayment(ask("40000000"), plain);
    later(60);
    expect((await checkPayment(ask("30000000"), plain)).body.decision).toBe("hold");
    expect(allowances.list()).toHaveLength(0);
  });

  it("does not ask the ledger for an asset without a daily budget", async () => {
    const text = JSON.stringify({ payers: [PAYER], rails: [rail], assets: [{ asset: USDC, decimals: 7, cap: "50000000" }], payees: [STORE] });
    const free = { ...config, policy: parsePolicy(text), policyText: text };
    await checkPayment(ask("40000000"), free);
    later(7);
    await checkPayment(ask("40000000"), free);
    expect(asked).toHaveLength(0);
    expect(allowances.list()).toHaveLength(0);
  });
});

describe("reconcile, called directly", () => {
  const allowance = (verdict: string, amount: string, minutesAgo: number, day = DAY): Allowance => ({
    verdict,
    payer: PAYER,
    payee: STORE,
    asset: USDC,
    amount,
    day,
    issuedAt: new Date(clock.getTime() - (minutesAgo + 5) * 60_000).toISOString(),
    expiresAt: new Date(clock.getTime() - minutesAgo * 60_000).toISOString(),
  });

  it("sorts allowances into settled, released and unknown, and leaves the live ones alone", async () => {
    for (const a of [allowance("paid", "10", 10), allowance("unpaid", "20", 10), allowance("live", "30", -3)]) {
      allowances.put(a);
      spending.record(PAYER, USDC, DAY, BigInt(a.amount));
    }
    ledger.push({ id: "t-1", amount: "10" });
    const done = await reconcile({ probe, allowances }, spending, PAYER, USDC, DAY, clock.getTime());
    expect(done.settled.map((a) => a.verdict)).toEqual(["paid"]);
    expect(done.released.map((a) => a.verdict)).toEqual(["unpaid"]);
    expect(done.unknown).toEqual([]);
    expect(spending.spent(PAYER, USDC, DAY)).toBe(40n);
    expect(allowances.list().map((a) => a.verdict).sort()).toEqual(["live", "paid"]);
  });

  it("honours a longer grace", async () => {
    allowances.put(allowance("recent", "10", 2));
    spending.record(PAYER, USDC, DAY, 10n);
    const done = await reconcile({ probe, allowances, graceSeconds: 600 }, spending, PAYER, USDC, DAY, clock.getTime());
    expect(done.released).toEqual([]);
    expect(spending.spent(PAYER, USDC, DAY)).toBe(10n);
  });

  it("looks only at the payer and asset it was asked about", async () => {
    allowances.put({ ...allowance("other", "10", 10), payer: "stellar:testnet:GOTHER" });
    await reconcile({ probe, allowances }, spending, PAYER, USDC, DAY, clock.getTime());
    expect(asked).toHaveLength(0);
    expect(allowances.list()).toHaveLength(1);
  });
});

describe("allowances kept in a file", () => {
  it("survive a restart, and drop earlier days when a new one is written", () => {
    const dir = mkdtempSync(join(tmpdir(), "kyp-allowances-"));
    try {
      const file = join(dir, "allowances.json");
      const base = { payer: PAYER, payee: STORE, asset: USDC, amount: "5", issuedAt: "2026-12-25T12:00:00.000Z", expiresAt: "2026-12-25T12:05:00.000Z" };
      fileAllowances(file).put({ ...base, verdict: "a", day: "2026-12-24" });
      fileAllowances(file).put({ ...base, verdict: "b", day: DAY });
      fileAllowances(file).put({ ...base, verdict: "c", day: DAY });
      expect(fileAllowances(file).list().map((a) => a.verdict)).toEqual(["b", "c"]);
      fileAllowances(file).put({ ...base, verdict: "b", day: DAY, transfer: "t-9" });
      expect(fileAllowances(file).list().find((a) => a.verdict === "b")!.transfer).toBe("t-9");
      expect(fileAllowances(file).remove("c")).toBe(true);
      expect(fileAllowances(file).remove("c")).toBe(false);
      expect(fileAllowances(file).list()).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the Stellar probe", () => {
  const probeOf = () => stellarSettlementProbe({ rpcUrl: "http://127.0.0.1:1" });
  const base: Allowance = { verdict: "v", payer: PAYER, payee: STORE, asset: USDC, amount: "1", day: DAY, issuedAt: new Date().toISOString(), expiresAt: new Date().toISOString() };

  it("refuses an asset it cannot look up, before asking anything", async () => {
    await expect(probeOf()({ ...base, asset: "eip155:8453/erc20:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }, new Set())).rejects.toThrow(/cannot look up/);
    await expect(probeOf()({ ...base, asset: "stellar:testnet/classic:USDC" }, new Set())).rejects.toThrow(/cannot look up/);
  });

  it("throws when the RPC server cannot be reached: the allowance keeps counting", async () => {
    await expect(probeOf()(base, new Set())).rejects.toBeDefined();
  });
});
