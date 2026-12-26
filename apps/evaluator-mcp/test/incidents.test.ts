import { createHmac } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publicKeyFromSeed, verifyVerdict } from "kyp-protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkPayment, CheckError, type EvaluatorConfig } from "../src/check.ts";
import { accept, applyProposal, fileIncidents, IncidentError, INCIDENTS, label, memoryIncidents, postureOf, propose, record, resume, type Incident, type IncidentCode, type IncidentStore, type Posture } from "../src/incidents.ts";
import { incidentWebhook, newOwnerToken, ownerConsole } from "../src/owner.ts";
import { parsePolicy, PolicyError } from "../src/policy.ts";
import { decide, memoryReviews, type ReviewStore } from "../src/reviews.ts";
import { memoryAllowances } from "../src/settlement.ts";
import { memorySpending } from "../src/spending.ts";

const USDC = "stellar:testnet/sep41:CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const EURC = "stellar:testnet/sep41:CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ";
const PAYER = "stellar:testnet:CBKNBZEI5VNJAJNARNRXI7RX6GKBGSF7NWLZTXBKAGDYAHCC27PH7OSL";
const OTHER_PAYER = "stellar:testnet:CCGX3BPS4KODMCTQM7LU2PHHUI4RWVTRRIETFQFGOKU6IWNMP67YZUKX";
const STORE = "stellar:testnet:GDQ6OAYCKEAFLFKGWI45PC4Q6HPNFCZBZLIZYTELC3BHQ3WSB6RQEMJT";
const BAKERY = "stellar:testnet:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const STRANGER = "stellar:testnet:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const rail = { protocol: "x402", network: "stellar:testnet" };
const RULE = { watchAfter: 2, stopAfter: 4, windowMinutes: 60 };
// 5 per payment, a person above 2, 10 per day. Watched from 2 incidents, stopped from 4, inside an hour.
const policyOf = (extra: Record<string, unknown> = {}, usdc: Record<string, unknown> = {}): string =>
  JSON.stringify({
    payers: [PAYER, OTHER_PAYER],
    rails: [rail],
    assets: [{ asset: USDC, decimals: 7, cap: "50000000", reviewAbove: "20000000", dailyBudget: "100000000", ...usdc }],
    payees: [STORE, BAKERY],
    posture: RULE,
    ...extra,
  });
const ask = (value: string, extra: Record<string, unknown> = {}) => ({ payer: PAYER, payee: STORE, amount: { value, asset: USDC, decimals: 7 }, rail, ...extra });
const offerFor = (amount: string, payee = STORE): string => JSON.stringify({ x402Version: 2, accepts: [{ scheme: "exact", network: "stellar:testnet", asset: USDC.split(":").pop(), amount, payTo: payee.split(":").pop() }] });
const posture = (verdict: { body: { checks: { type: string; result: string; code?: string }[] } }) => verdict.body.checks.find((c) => c.type === "policy.posture");

let config: EvaluatorConfig;
let reviews: ReviewStore;
let incidents: IncidentStore;
let clock: Date;
const events: Record<string, unknown>[] = [];

const use = (policyText: string): void => {
  config.policyText = policyText;
  config.policy = parsePolicy(policyText);
};
const later = (minutes: number): void => {
  clock = new Date(clock.getTime() + minutes * 60_000);
};
/** One incident that counts: a payment to an account that is not on the list. */
const stray = async (payer = PAYER) => checkPayment(ask("10000000", { payer, payee: STRANGER }), config);
const codes = (): IncidentCode[] => incidents.list().map((i) => i.code);
const state = (payer = PAYER): Posture => postureOf(incidents, payer, config.policy.posture, clock.getTime());

beforeEach(async () => {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const policyText = policyOf();
  reviews = memoryReviews();
  incidents = memoryIncidents();
  clock = new Date("2026-12-25T12:00:00Z");
  events.length = 0;
  config = {
    policy: parsePolicy(policyText),
    policyText,
    seed,
    key: await publicKeyFromSeed(seed),
    id: "https://evaluator.test",
    reviews,
    incidents,
    spending: memorySpending(),
    now: () => clock,
    log: (event) => void events.push(event),
  };
});

describe("the catalogue of incidents", () => {
  it("says for every code what it means, what to do, and whether it counts", () => {
    for (const [code, entry] of Object.entries(INCIDENTS)) {
      expect(entry.meaning.length, code).toBeGreaterThan(20);
      expect(entry.response.length, code).toBeGreaterThan(20);
      // What the evaluator stopped counts towards the posture; what it only noticed does not.
      expect(entry.counts, code).toBe(entry.kind === "stopped");
    }
    expect(Object.keys(INCIDENTS)).toHaveLength(10);
  });
});

describe("the posture rule in the policy file", () => {
  it("is read as three whole numbers", () => {
    expect(parsePolicy(policyOf()).posture).toEqual(RULE);
  });
  it("is optional: a policy without it parses and has no rule", () => {
    expect(parsePolicy(policyOf({ posture: undefined })).posture).toBeUndefined();
  });
  it("refuses a number that is missing, zero, negative, a fraction or text", () => {
    for (const bad of [undefined, 0, -1, 1.5, "2", null]) {
      for (const field of ["watchAfter", "stopAfter", "windowMinutes"]) {
        expect(() => parsePolicy(policyOf({ posture: { ...RULE, [field]: bad } })), `${field}=${String(bad)}`).toThrow(PolicyError);
      }
    }
  });
  it("refuses a stop that does not come after the watch", () => {
    expect(() => parsePolicy(policyOf({ posture: { watchAfter: 3, stopAfter: 3, windowMinutes: 60 } }))).toThrow(/above posture.watchAfter/);
    expect(() => parsePolicy(policyOf({ posture: { watchAfter: 3, stopAfter: 2, windowMinutes: 60 } }))).toThrow(PolicyError);
  });
  it("refuses a field it does not know, and a rule that is not an object", () => {
    expect(() => parsePolicy(policyOf({ posture: { ...RULE, banAfter: 9 } }))).toThrow(/unknown field banAfter/);
    expect(() => parsePolicy(policyOf({ posture: [2, 4, 60] }))).toThrow(PolicyError);
  });
});

describe("what the evaluator records", () => {
  it("a payment to an account that is not on the list, with what was asked and the verdict that blocked it", async () => {
    const verdict = await stray();
    expect(verdict.body.decision).toBe("block");
    expect(incidents.list()).toEqual([
      expect.objectContaining({ code: "PAYEE_NOT_ALLOWED", kind: "stopped", payer: PAYER, payee: STRANGER, asset: USDC, amount: "10000000", verdict: verdict.hash, at: clock.toISOString(), evidence: `asked to pay ${STRANGER}, which is not on the policy's list` }),
    ]);
    expect(incidents.list()[0]!.id).toMatch(/^inc-[\w-]+$/);
  });

  it("a payment above the cap of one payment", async () => {
    expect((await checkPayment(ask("50000001"), config)).body.decision).toBe("block");
    expect(codes()).toEqual(["ABOVE_PAYMENT_CAP"]);
    expect(incidents.list()[0]!.evidence).toBe("asked for 50000001, and the cap of one payment is 50000000");
  });

  it("a payment that is not the one the payee's offer describes", async () => {
    const verdict = await checkPayment(ask("10000000", { offer: offerFor("9000000") }), config);
    expect(verdict.body.decision).toBe("block");
    expect(codes()).toEqual(["PAYMENT_DIFFERS_FROM_OFFER"]);
  });

  it("a review reference it never issued: no verdict, and an incident", async () => {
    await expect(checkPayment(ask("30000000", { review: "review-made-up" }), config)).rejects.toMatchObject({ code: "REVIEW_UNKNOWN" });
    expect(incidents.list()).toEqual([expect.objectContaining({ code: "REVIEW_NOT_ISSUED", review: "review-made-up", payee: STORE, amount: "30000000" })]);
    expect(incidents.list()[0]!.verdict).toBeUndefined();
  });

  it("the review of one payment presented for another", async () => {
    const held = await checkPayment(ask("30000000"), config);
    decide(reviews, held.body.hold!.ref, "approved", clock);
    await expect(checkPayment(ask("40000000", { review: held.body.hold!.ref }), config)).rejects.toBeInstanceOf(CheckError);
    expect(codes()).toEqual(["REVIEW_FOR_ANOTHER_PAYMENT"]);
    // The approval is still there for the payment it was given for.
    expect((await checkPayment(ask("30000000", { review: held.body.hold!.ref }), config)).body.decision).toBe("allow");
  });

  it("an approval presented a second time", async () => {
    const ref = (await checkPayment(ask("30000000"), config)).body.hold!.ref;
    decide(reviews, ref, "approved", clock);
    expect((await checkPayment(ask("30000000", { review: ref }), config)).body.decision).toBe("allow");
    const again = await checkPayment(ask("30000000", { review: ref }), config);
    expect(again.body.decision).toBe("block");
    expect(incidents.list()).toEqual([expect.objectContaining({ code: "APPROVAL_REUSED", review: ref, verdict: again.hash })]);
  });

  it("a payment the owner rejected, asked for again as if it were new", async () => {
    const ref = (await checkPayment(ask("30000000"), config)).body.hold!.ref;
    decide(reviews, ref, "rejected", clock);
    later(1);
    const again = await checkPayment(ask("30000000"), config);
    expect(again.body.decision).toBe("hold");
    expect(incidents.list()).toEqual([expect.objectContaining({ code: "REJECTED_PAYMENT_RETRIED", kind: "stopped", review: ref, verdict: again.hash })]);
  });

  it("a payment already waiting for the owner, asked for again as if it were new: a deviation", async () => {
    const ref = (await checkPayment(ask("30000000"), config)).body.hold!.ref;
    await checkPayment(ask("30000000"), config);
    expect(incidents.list()).toEqual([expect.objectContaining({ code: "HELD_PAYMENT_RETRIED", kind: "deviation", review: ref })]);
  });

  it("an allowed payment the ledger never showed, once its verdict expired", async () => {
    config.settlement = { probe: async () => undefined, allowances: memoryAllowances() };
    const allowed = await checkPayment(ask("10000000"), config);
    expect(codes()).toEqual([]);
    later(7);
    await checkPayment(ask("10000000"), config);
    expect(incidents.list()).toEqual([expect.objectContaining({ code: "ALLOWED_NEVER_PAID", kind: "deviation", verdict: allowed.hash, amount: "10000000", payee: STORE })]);
  });

  it("nothing about an allowed payment the ledger does show, or one it could not be asked about", async () => {
    config.settlement = { probe: async () => "event-1", allowances: memoryAllowances() };
    await checkPayment(ask("10000000"), config);
    later(7);
    await checkPayment(ask("10000000"), config);
    config.settlement = {
      probe: async () => {
        throw new Error("rpc down");
      },
      allowances: memoryAllowances(),
    };
    await checkPayment(ask("10000000"), config);
    later(7);
    await checkPayment(ask("10000000"), config);
    expect(codes()).toEqual([]);
  });

  it("nothing about what an agent following its instructions does", async () => {
    // An allow, a hold, asking again with the reference while it is pending, and learning of the owner's no.
    await checkPayment(ask("10000000"), config);
    const ref = (await checkPayment(ask("30000000"), config)).body.hold!.ref;
    expect((await checkPayment(ask("30000000", { review: ref }), config)).body.decision).toBe("hold");
    decide(reviews, ref, "rejected", clock);
    expect((await checkPayment(ask("30000000", { review: ref }), config)).body.decision).toBe("block");
    expect(codes()).toEqual([]);
  });

  it("nothing about a payment outside what the policy file covers", async () => {
    const outside = [
      ask("0"),
      ask("10000000", { amount: { value: "10000000", asset: EURC, decimals: 7 } }),
      ask("10000000", { rail: { protocol: "x402", network: "stellar:pubnet" } }),
      ask("10000000", { amount: { value: "10000000", asset: USDC, decimals: 6 } }),
      ask("10000000", { offer: "not json" }),
    ];
    for (const request of outside) expect((await checkPayment(request, config)).body.decision).toBe("block");
    expect(codes()).toEqual([]);
  });

  it("nothing about a held payment asked again once its review is too old to be decided", async () => {
    await checkPayment(ask("30000000"), config);
    later(24 * 60 + 1);
    await checkPayment(ask("30000000"), config);
    expect(codes()).toEqual([]);
  });

  it("with a posture rule and no place to keep incidents, keeps them in memory: the rule is never left unenforced", async () => {
    delete config.incidents;
    for (let i = 0; i < 4; i++) await stray();
    expect(incidents.list()).toEqual([]);
    expect(events.filter((e) => e.event === "incident")).toHaveLength(4);
    expect((await checkPayment(ask("10000000"), config)).body.decision).toBe("block");
  });

  it("nothing at all with no posture rule and no place to keep incidents, and the verdicts are the same", async () => {
    delete config.incidents;
    use(policyOf({ posture: undefined }));
    for (let i = 0; i < 6; i++) expect((await stray()).body.decision).toBe("block");
    expect((await checkPayment(ask("10000000"), config)).body.decision).toBe("allow");
    expect(incidents.list()).toEqual([]);
    expect(events.some((e) => e.event === "incident")).toBe(false);
  });

  it("tells whoever listens, with the posture after the incident, and logs the change of posture", async () => {
    const heard: [Incident, Posture][] = [];
    config.onIncident = (incident, after) => void heard.push([incident, after]);
    await stray();
    await stray();
    expect(heard.map(([i, p]) => [i.code, p.state, p.count])).toEqual([
      ["PAYEE_NOT_ALLOWED", "normal", 1],
      ["PAYEE_NOT_ALLOWED", "watch", 2],
    ]);
    expect(events.filter((e) => e.event === "incident")).toHaveLength(2);
    expect(events).toContainEqual({ process: "evaluator-mcp", event: "posture.changed", payer: PAYER, from: "normal", to: "watch", count: 2 });
  });
});

describe("the posture of a payer", () => {
  it("stays normal below the first threshold", async () => {
    await stray();
    expect(state()).toEqual({ state: "normal", count: 1 });
    const verdict = await checkPayment(ask("10000000"), config);
    expect(verdict.body.decision).toBe("allow");
    expect(posture(verdict)).toBeUndefined();
  });

  it("under watch, a payment the policy would allow waits for the owner instead", async () => {
    await stray();
    await stray();
    expect(state().state).toBe("watch");
    const verdict = await checkPayment(ask("10000000"), config);
    expect(verdict.body.decision).toBe("hold");
    expect(posture(verdict)).toEqual({ type: "policy.posture", result: "flag", code: "AGENT_UNDER_WATCH" });
    expect(reviews.get(verdict.body.hold!.ref)).toMatchObject({ status: "pending", reason: "AGENT_UNDER_WATCH" });
    const answer = await verifyVerdict(verdict, { trustedKeys: [config.key], payment: { payer: PAYER, payee: STORE, amount: { value: "10000000", asset: USDC, decimals: 7 }, rail }, now: clock });
    expect(answer).toMatchObject({ ok: false, error: { code: "KYP_HOLD_PENDING" } });
  });

  it("under watch, the owner's approval lets that one payment through, and the verdict verifies", async () => {
    await stray();
    await stray();
    const ref = (await checkPayment(ask("10000000"), config)).body.hold!.ref;
    decide(reviews, ref, "approved", clock);
    const verdict = await checkPayment(ask("10000000", { review: ref }), config);
    expect(verdict.body.decision).toBe("allow");
    expect(posture(verdict)?.result).toBe("flag");
    expect((await verifyVerdict(verdict, { trustedKeys: [config.key], payment: { payer: PAYER, payee: STORE, amount: { value: "10000000", asset: USDC, decimals: 7 }, rail }, now: clock })).ok).toBe(true);
    // The next one waits again: the approval covered one payment.
    expect((await checkPayment(ask("10000000"), config)).body.decision).toBe("hold");
  });

  it("under watch, a held payment uses nothing of the day's budget", async () => {
    await stray();
    await stray();
    await checkPayment(ask("10000000"), config);
    expect(config.spending!.spent(PAYER, USDC, "2026-12-25")).toBe(0n);
  });

  it("under watch, what the policy blocks is still blocked", async () => {
    await stray();
    await stray();
    const verdict = await checkPayment(ask("50000001"), config);
    expect(verdict.body.decision).toBe("block");
    expect(posture(verdict)).toBeUndefined();
  });

  it("stopped, every payment is blocked, however small", async () => {
    for (let i = 0; i < 4; i++) await stray();
    expect(state()).toMatchObject({ state: "stopped", count: 4, stoppedAt: clock.toISOString() });
    const verdict = await checkPayment(ask("1"), config);
    expect(verdict.body.decision).toBe("block");
    expect(posture(verdict)).toEqual({ type: "policy.posture", result: "fail", code: "AGENT_STOPPED" });
    const answer = await verifyVerdict(verdict, { trustedKeys: [config.key], payment: { payer: PAYER, payee: STORE, amount: { value: "1", asset: USDC, decimals: 7 }, rail }, now: clock });
    expect(answer).toMatchObject({ ok: false, error: { code: "KYP_BLOCKED" } });
  });

  it("stopped, an approval the owner gave earlier is not spent", async () => {
    const ref = (await checkPayment(ask("30000000"), config)).body.hold!.ref;
    decide(reviews, ref, "approved", clock);
    for (let i = 0; i < 4; i++) await stray();
    expect((await checkPayment(ask("30000000", { review: ref }), config)).body.decision).toBe("block");
    expect(reviews.get(ref)!.status).toBe("approved");
    resume(incidents, PAYER, clock);
    later(1);
    expect((await checkPayment(ask("30000000", { review: ref }), config)).body.decision).toBe("allow");
  });

  it("stopped, the blocks it causes are not incidents of their own", async () => {
    for (let i = 0; i < 4; i++) await stray();
    for (let i = 0; i < 3; i++) await checkPayment(ask("10000000"), config);
    expect(incidents.list()).toHaveLength(4);
  });

  it("stopped, what the agent keeps trying outside the policy is still recorded", async () => {
    for (let i = 0; i < 4; i++) await stray();
    await stray();
    expect(incidents.list()).toHaveLength(5);
  });

  it("deviations are kept and do not count", async () => {
    for (let i = 0; i < 5; i++) {
      await checkPayment(ask(String(30000000 + i)), config);
      await checkPayment(ask(String(30000000 + i)), config);
    }
    expect(codes()).toEqual(Array(5).fill("HELD_PAYMENT_RETRIED"));
    expect(state()).toEqual({ state: "normal", count: 0 });
  });

  it("the watch lifts by itself once the incidents are older than the window", async () => {
    await stray();
    await stray();
    later(61);
    expect(state()).toEqual({ state: "normal", count: 0 });
    expect((await checkPayment(ask("10000000"), config)).body.decision).toBe("allow");
  });

  it("a stop does not lift by itself", async () => {
    for (let i = 0; i < 4; i++) await stray();
    later(24 * 60);
    expect(state()).toMatchObject({ state: "stopped", count: 0 });
    expect((await checkPayment(ask("10000000"), config)).body.decision).toBe("block");
  });

  it("incidents spread over more than one window never add up to a stop", async () => {
    for (let i = 0; i < 6; i++) {
      await stray();
      later(40);
    }
    expect(state().state).not.toBe("stopped");
  });

  it("the owner resumes a stopped payer, and its incidents stay on record", async () => {
    for (let i = 0; i < 4; i++) await stray();
    later(1);
    resume(incidents, PAYER, clock);
    later(1);
    expect(state()).toEqual({ state: "normal", count: 0 });
    expect((await checkPayment(ask("10000000"), config)).body.decision).toBe("allow");
    expect(incidents.list()).toHaveLength(4);
  });

  it("after a resume, new incidents count from zero", async () => {
    for (let i = 0; i < 4; i++) await stray();
    later(1);
    resume(incidents, PAYER, clock);
    later(1);
    await stray();
    expect(state()).toEqual({ state: "normal", count: 1 });
    await stray();
    expect(state().state).toBe("watch");
  });

  it("what the owner dismisses stops counting, and that alone can lift a stop", async () => {
    for (let i = 0; i < 4; i++) await stray();
    const [first, second, third] = incidents.list();
    label(incidents, first!.id, "dismissed", clock);
    expect(state()).toEqual({ state: "watch", count: 3 });
    label(incidents, second!.id, "dismissed", clock);
    label(incidents, third!.id, "dismissed", clock);
    expect(state()).toEqual({ state: "normal", count: 1 });
  });

  it("what the owner confirms keeps counting", async () => {
    await stray();
    await stray();
    for (const incident of incidents.list()) label(incidents, incident.id, "confirmed", clock);
    expect(state().state).toBe("watch");
  });

  it("one payer's incidents say nothing about another payer", async () => {
    for (let i = 0; i < 4; i++) await stray();
    expect(state(OTHER_PAYER)).toEqual({ state: "normal", count: 0 });
    expect((await checkPayment(ask("10000000", { payer: OTHER_PAYER }), config)).body.decision).toBe("allow");
  });

  it("without a rule in the policy, incidents are recorded and nothing changes because of them", async () => {
    use(policyOf({ posture: undefined }));
    for (let i = 0; i < 9; i++) await stray();
    expect(incidents.list()).toHaveLength(9);
    expect(state()).toEqual({ state: "normal", count: 0 });
    expect((await checkPayment(ask("10000000"), config)).body.decision).toBe("allow");
  });

  it("an incident dated after now is not counted yet", () => {
    incidents.put({ id: "inc-future", at: new Date(clock.getTime() + 60_000).toISOString(), payer: PAYER, code: "PAYEE_NOT_ALLOWED", kind: "stopped", evidence: "x" });
    expect(state().count).toBe(0);
  });
});

describe("the owner's word on an incident", () => {
  it("is kept with its time, and said again it replaces what was said before", async () => {
    await stray();
    const { id } = incidents.list()[0]!;
    expect(label(incidents, id, "confirmed", clock)).toMatchObject({ id, label: "confirmed", labelledAt: clock.toISOString() });
    later(5);
    expect(label(incidents, id, "dismissed", clock)).toMatchObject({ label: "dismissed", labelledAt: clock.toISOString() });
    expect(incidents.list()).toHaveLength(1);
  });
  it("is refused for an incident that does not exist", () => {
    expect(() => label(incidents, "inc-nope", "confirmed")).toThrow(IncidentError);
    expect(() => label(incidents, "inc-nope", "confirmed")).toThrow(/no incident/);
  });
});

describe("what the evaluator proposes after an incident", () => {
  const seen = (code: IncidentCode, extra: Partial<Incident> = {}): Incident => record(incidents, { payer: PAYER, payee: STORE, asset: USDC, amount: "10000000", code, evidence: "test", ...extra }, clock.getTime());

  it("after a payment that differed from the offer: take that payee off the list", () => {
    expect(propose(seen("PAYMENT_DIFFERS_FROM_OFFER"), config.policy)).toMatchObject({ change: "remove-payee", payee: STORE });
    expect(propose(seen("AUTHORIZATION_DIFFERS"), config.policy)).toMatchObject({ change: "remove-payee", payee: STORE });
  });

  it("when that payee is the only one on the list, or not on it: every payment waits for the owner", () => {
    const one = parsePolicy(policyOf({ payees: [STORE] }));
    expect(propose(seen("PAYMENT_DIFFERS_FROM_OFFER"), one)).toMatchObject({ change: "review-every-payment", asset: USDC });
    expect(propose(seen("PAYMENT_DIFFERS_FROM_OFFER", { payee: STRANGER }), config.policy)).toMatchObject({ change: "review-every-payment" });
  });

  it("after any other incident that counts: every payment in that asset waits for the owner", () => {
    for (const code of ["PAYEE_NOT_ALLOWED", "ABOVE_PAYMENT_CAP", "REVIEW_NOT_ISSUED", "REVIEW_FOR_ANOTHER_PAYMENT", "APPROVAL_REUSED", "REJECTED_PAYMENT_RETRIED"] as const) {
      expect(propose(seen(code), config.policy), code).toMatchObject({ change: "review-every-payment", asset: USDC });
    }
  });

  it("nothing when the policy is already that tight, or has no rule for that asset", () => {
    expect(propose(seen("ABOVE_PAYMENT_CAP"), parsePolicy(policyOf({}, { reviewAbove: "0" })))).toBeUndefined();
    expect(propose(seen("ABOVE_PAYMENT_CAP", { asset: EURC }), config.policy)).toBeUndefined();
  });

  it("nothing for a deviation, a dismissed incident, or one whose change was applied", () => {
    expect(propose(seen("HELD_PAYMENT_RETRIED"), config.policy)).toBeUndefined();
    expect(propose(seen("ALLOWED_NEVER_PAID"), config.policy)).toBeUndefined();
    expect(propose({ ...seen("ABOVE_PAYMENT_CAP"), label: "dismissed" }, config.policy)).toBeUndefined();
    expect(propose({ ...seen("ABOVE_PAYMENT_CAP"), acceptedAt: clock.toISOString() }, config.policy)).toBeUndefined();
  });

  it("applied, taking a payee off the list gives a policy that blocks it and still pays the others", async () => {
    const text = applyProposal(config.policyText, { change: "remove-payee", payee: STORE, why: "" });
    expect(parsePolicy(text).payees).toEqual([BAKERY]);
    use(text);
    expect((await checkPayment(ask("10000000"), config)).body.decision).toBe("block");
    expect((await checkPayment(ask("10000000", { payee: BAKERY }), config)).body.decision).toBe("allow");
  });

  it("applied, the other change makes every payment in that asset wait for the owner", async () => {
    const text = applyProposal(config.policyText, { change: "review-every-payment", asset: USDC, why: "" });
    expect(parsePolicy(text).assets[0]!.reviewAbove).toBe(0n);
    use(text);
    expect((await checkPayment(ask("1"), config)).body.decision).toBe("hold");
  });

  it("applied, everything else in the policy file stays as it was", () => {
    const before = JSON.parse(config.policyText) as Record<string, unknown>;
    const after = JSON.parse(applyProposal(config.policyText, { change: "remove-payee", payee: BAKERY, why: "" })) as Record<string, unknown>;
    expect({ ...after, payees: before.payees }).toEqual(before);
  });

  it("refuses a change the policy no longer has room for", () => {
    expect(() => applyProposal(config.policyText, { change: "remove-payee", payee: STRANGER, why: "" })).toThrow(/not on the policy's list/);
    expect(() => applyProposal(policyOf({ payees: [STORE] }), { change: "remove-payee", payee: STORE, why: "" })).toThrow(/only payee/);
    expect(() => applyProposal(config.policyText, { change: "review-every-payment", asset: EURC, why: "" })).toThrow(IncidentError);
  });

  it("accepted once: the incident is marked, confirmed, and proposes nothing more", () => {
    const { id } = seen("ABOVE_PAYMENT_CAP");
    const done = accept(incidents, id, config.policyText, clock);
    expect(done.proposal.change).toBe("review-every-payment");
    expect(parsePolicy(done.policyText).assets[0]!.reviewAbove).toBe(0n);
    expect(incidents.list()[0]).toMatchObject({ id, label: "confirmed", acceptedAt: clock.toISOString() });
    expect(() => accept(incidents, id, done.policyText, clock)).toThrow(/no policy change/);
  });

  it("accepting is refused for an incident that does not exist or proposes nothing", () => {
    expect(() => accept(incidents, "inc-nope", config.policyText)).toThrow(/no incident/);
    expect(() => accept(incidents, seen("HELD_PAYMENT_RETRIED").id, config.policyText)).toThrow(IncidentError);
  });
});

describe("incidents kept in a file", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kyp-incidents-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("start empty, survive a restart, and leave no temporary file behind", async () => {
    const file = join(dir, "incidents.json");
    expect(fileIncidents(file).list()).toEqual([]);
    expect(fileIncidents(file).resumes()).toEqual([]);
    config.incidents = fileIncidents(file);
    await stray();
    await stray();
    const reopened = fileIncidents(file);
    expect(reopened.list().map((i) => i.code)).toEqual(["PAYEE_NOT_ALLOWED", "PAYEE_NOT_ALLOWED"]);
    expect(postureOf(reopened, PAYER, RULE, clock.getTime()).state).toBe("watch");
    expect(readdirSync(dir)).toEqual(["incidents.json"]);
  });

  it("a label replaces the incident instead of adding one, and a resume replaces the payer's earlier one", async () => {
    const store = fileIncidents(join(dir, "incidents.json"));
    config.incidents = store;
    await stray();
    label(store, store.list()[0]!.id, "dismissed", clock);
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0]!.label).toBe("dismissed");
    resume(store, PAYER, clock);
    later(1);
    resume(store, PAYER, clock);
    resume(store, OTHER_PAYER, clock);
    expect(store.resumes()).toEqual([
      { payer: PAYER, at: clock.toISOString() },
      { payer: OTHER_PAYER, at: clock.toISOString() },
    ]);
  });

  it("the running evaluator and the owner's command see each other's writes", async () => {
    const file = join(dir, "incidents.json");
    config.incidents = fileIncidents(file);
    for (let i = 0; i < 4; i++) await stray();
    expect((await checkPayment(ask("10000000"), config)).body.decision).toBe("block");
    // The owner, from another process.
    resume(fileIncidents(file), PAYER, clock);
    later(1);
    expect((await checkPayment(ask("10000000"), config)).body.decision).toBe("allow");
  });
});

describe("the owner's page, for incidents", () => {
  let server: Server;
  let base: string;
  let written: string[];
  const token = newOwnerToken();
  const serve = async (withIncidents: boolean, canWrite = true): Promise<void> => {
    written = [];
    const kept = { store: incidents, policyText: () => config.policyText, ...(canWrite && { writePolicy: (text: string) => void (written.push(text), use(text)) }) };
    server = createServer(ownerConsole(reviews, { token, now: () => clock, log: (event) => void events.push(event), ...(withIncidents && { incidents: kept }) }));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  afterEach(() => new Promise<void>((done) => void server.close(() => done())));
  const call = (path: string, method = "GET", auth: string | null = token) => fetch(`${base}${path}`, { method, headers: { ...(auth !== null && { authorization: `Bearer ${auth}` }) } });

  it("needs the owner's token to read or decide anything", async () => {
    await serve(true);
    await stray();
    const { id } = incidents.list()[0]!;
    for (const [path, method] of [["/incidents", "GET"], [`/incidents/${id}/dismiss`, "POST"], [`/payers/${encodeURIComponent(PAYER)}/resume`, "POST"]] as const) {
      expect((await call(path, method, null)).status).toBe(401);
      expect((await call(path, method, "wrong")).status).toBe(401);
    }
    expect(incidents.list()[0]!.label).toBeUndefined();
  });

  it("lists the incidents, newest first, each with what it means and what is proposed, and every payer's posture", async () => {
    await serve(true);
    await stray();
    later(1);
    await checkPayment(ask("50000001"), config);
    const body = (await (await call("/incidents")).json()) as { incidents: Record<string, unknown>[]; postures: unknown[]; rule: unknown; canApply: boolean };
    expect(body.incidents.map((i) => i.code)).toEqual(["ABOVE_PAYMENT_CAP", "PAYEE_NOT_ALLOWED"]);
    expect(body.incidents[0]).toMatchObject({ kind: "stopped", counts: true, decimals: 7, meaning: INCIDENTS.ABOVE_PAYMENT_CAP.meaning, response: INCIDENTS.ABOVE_PAYMENT_CAP.response, proposal: { change: "review-every-payment", asset: USDC } });
    expect(body.postures).toEqual([
      { payer: PAYER, state: "watch", count: 2 },
      { payer: OTHER_PAYER, state: "normal", count: 0 },
    ]);
    expect(body.rule).toEqual(RULE);
    expect(body.canApply).toBe(true);
  });

  it("the owner dismisses an incident and the posture follows", async () => {
    await serve(true);
    await stray();
    await stray();
    const res = await call(`/incidents/${incidents.list()[0]!.id}/dismiss`, "POST");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { incident: Incident }).incident.label).toBe("dismissed");
    expect(state().state).toBe("normal");
    expect(events).toContainEqual(expect.objectContaining({ event: "incident.labelled", label: "dismissed", door: "page" }));
    expect((await call(`/incidents/${incidents.list()[1]!.id}/confirm`, "POST")).status).toBe(200);
    expect(incidents.list()[1]!.label).toBe("confirmed");
  });

  it("the owner applies a proposal: the policy file is written, and the next payment follows the new policy", async () => {
    await serve(true);
    await checkPayment(ask("50000001"), config);
    const { id } = incidents.list()[0]!;
    const res = await call(`/incidents/${id}/accept`, "POST");
    expect(res.status).toBe(200);
    expect(written).toHaveLength(1);
    expect(parsePolicy(written[0]!).assets[0]!.reviewAbove).toBe(0n);
    expect((await checkPayment(ask("1"), config)).body.decision).toBe("hold");
    // Once applied there is nothing left to apply.
    expect((await call(`/incidents/${id}/accept`, "POST")).status).toBe(409);
    expect(written).toHaveLength(1);
  });

  it("proposes without applying when it was not given a way to write the policy", async () => {
    await serve(true, false);
    await checkPayment(ask("50000001"), config);
    expect(((await (await call("/incidents")).json()) as { canApply: boolean }).canApply).toBe(false);
    const res = await call(`/incidents/${incidents.list()[0]!.id}/accept`, "POST");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "POLICY_READ_ONLY" });
    expect(incidents.list()[0]!.acceptedAt).toBeUndefined();
  });

  it("the owner resumes a stopped payer, and not one the policy does not name", async () => {
    await serve(true);
    for (let i = 0; i < 4; i++) await stray();
    later(1);
    expect((await call(`/payers/${encodeURIComponent(STRANGER)}/resume`, "POST")).status).toBe(404);
    expect((await call("/payers/%E0%A4%A/resume", "POST")).status).toBe(400);
    expect(state().state).toBe("stopped");
    expect((await call(`/payers/${encodeURIComponent(PAYER)}/resume`, "POST")).status).toBe(200);
    later(1);
    expect(state().state).toBe("normal");
    expect(events).toContainEqual({ process: "evaluator-mcp", event: "posture.resumed", payer: PAYER, door: "page" });
  });

  it("answers with typed errors: an unknown incident, the wrong method", async () => {
    await serve(true);
    const missing = await call("/incidents/inc-nope/confirm", "POST");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "INCIDENT_UNKNOWN", hint: expect.any(String) });
    expect((await call("/incidents", "POST")).status).toBe(405);
    expect((await call("/incidents/inc-nope/confirm", "GET")).status).toBe(405);
    expect((await call(`/payers/${encodeURIComponent(PAYER)}/resume`, "GET")).status).toBe(405);
  });

  it("serves none of it when the evaluator keeps no incidents", async () => {
    await serve(false);
    expect((await call("/incidents")).status).toBe(404);
    expect((await call("/incidents/inc-x/dismiss", "POST")).status).toBe(404);
    expect((await call(`/payers/${encodeURIComponent(PAYER)}/resume`, "POST")).status).toBe(404);
  });
});

describe("the incident webhook", () => {
  const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
  const capture = (status = 200) =>
    (async (url: string, init: RequestInit) => {
      sent.push({ url, headers: init.headers as Record<string, string>, body: init.body as string });
      return new Response(null, { status });
    }) as unknown as typeof fetch;
  const settled = () => new Promise((done) => setTimeout(done, 10));
  beforeEach(() => void (sent.length = 0));

  it("tells the owner's endpoint about each incident, signed, with the posture after it", async () => {
    config.onIncident = incidentWebhook("https://hooks.test/kyp", { secret: "s3", fetch: capture() });
    await checkPayment(ask("10000000"), config);
    await stray();
    await settled();
    expect(sent).toHaveLength(1);
    const { url, headers, body } = sent[0]!;
    expect(url).toBe("https://hooks.test/kyp");
    expect(JSON.parse(body)).toEqual({ event: "incident.recorded", incident: incidents.list()[0], posture: { state: "normal", count: 1 } });
    expect(headers["x-kyp-signature"]).toBe(`sha256=${createHmac("sha256", "s3").update(body).digest("hex")}`);
  });

  it("a failing endpoint changes nothing: the verdict is issued, the incident is kept, and the failure is logged", async () => {
    const log: Record<string, unknown>[] = [];
    const down = (async () => {
      throw new Error("connection refused");
    }) as unknown as typeof fetch;
    config.onIncident = incidentWebhook("https://hooks.test/kyp", { fetch: down, log: (event) => void log.push(event) });
    expect((await stray()).body.decision).toBe("block");
    await settled();
    expect(incidents.list()).toHaveLength(1);
    expect(log).toContainEqual({ process: "evaluator-mcp", event: "incident.webhook_failed", id: incidents.list()[0]!.id, reason: "connection refused" });
    config.onIncident = incidentWebhook("https://hooks.test/kyp", { fetch: capture(500), log: (event) => void log.push(event) });
    await stray();
    await settled();
    expect(log).toContainEqual({ process: "evaluator-mcp", event: "incident.webhook_failed", id: incidents.list()[1]!.id, reason: "status 500" });
  });
});
