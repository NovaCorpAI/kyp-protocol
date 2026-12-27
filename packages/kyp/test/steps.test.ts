/**
 * The verifier, one comparison at a time. Mutation testing (`pnpm mutation`)
 * showed that the vectors and the earlier tests did not notice when some
 * single comparisons of section 6 were removed, for example the asset or the
 * rail protocol. Each test here fails if the line it names stops doing its job.
 */
import { describe, expect, it } from "vitest";
import {
  MAX_CLOCK_SKEW_SECONDS,
  newVerdictId,
  publicKeyFromSeed,
  readKypRequirement,
  readKypVerdict,
  signVerdict,
  verifyVerdict,
  type PresentedPayment,
  type VerdictBody,
} from "../src/index.ts";

const seed = new Uint8Array(32).fill(9);
const key = await publicKeyFromSeed(seed);
const payment: PresentedPayment = {
  payer: "stellar:testnet:CPAYER",
  payee: "stellar:testnet:GPAYEE",
  amount: { value: "5000000", asset: "stellar:testnet/sep41:CUSDC", decimals: 7 },
  rail: { protocol: "x402", network: "stellar:testnet" },
};
const ESCROW = "stellar:testnet:CESCROW";
const ISSUED = "2026-12-10T15:00:00Z";
const EXPIRES = "2026-12-10T15:10:00Z";
const DURING = new Date("2026-12-10T15:01:00Z");

function body(over: Partial<VerdictBody> = {}): VerdictBody {
  return {
    v: "kyp-verdict-0",
    id: newVerdictId(),
    issuedAt: ISSUED,
    expiresAt: EXPIRES,
    decision: "allow",
    level: 0,
    checks: [{ type: "policy.limits", result: "pass" }],
    evaluator: { id: "https://evaluator.example", alg: "ed25519", key },
    payer: payment.payer,
    payee: { account: payment.payee },
    amount: payment.amount,
    rail: payment.rail,
    policyHash: "0".repeat(64),
    ...over,
  };
}

async function verify(over: Partial<VerdictBody>, presented: PresentedPayment = payment, now: Date = DURING) {
  const verdict = await signVerdict(body(over), seed);
  return verifyVerdict(JSON.parse(JSON.stringify(verdict)), { trustedKeys: [key], payment: presented, now });
}

const errorOf = (result: Awaited<ReturnType<typeof verify>>) => (result.ok ? undefined : result.error);

describe("step 6: the verdict is about this payment, field by field", () => {
  const differing: [string, PresentedPayment][] = [
    ["payer", { ...payment, payer: "stellar:testnet:COTHER" }],
    ["payee", { ...payment, payee: "stellar:testnet:GOTHER" }],
    ["asset", { ...payment, amount: { ...payment.amount, asset: "stellar:testnet/sep41:CLOOKALIKE" } }],
    ["decimals", { ...payment, amount: { ...payment.amount, decimals: 6 } }],
    ["amount", { ...payment, amount: { ...payment.amount, value: "5000001" } }],
    ["rail.protocol", { ...payment, rail: { ...payment.rail, protocol: "mpp" } }],
    ["rail.network", { ...payment, rail: { ...payment.rail, network: "stellar:pubnet" } }],
  ];
  it.each(differing)("a different %s is a mismatch that names it", async (field, presented) => {
    const error = errorOf(await verify({}, presented));
    expect(error?.code).toBe("KYP_PAYMENT_MISMATCH");
    expect(error?.message).toBe(`the verdict does not cover this payment: ${field} differs`);
  });

  it("the same payment passes, and the destination is the payee", async () => {
    const result = await verify({});
    expect(result).toMatchObject({ ok: true, decision: "allow", destination: payment.payee });
  });

  it("a wrong payee under an allow carries no hint to pay someone else", async () => {
    const error = errorOf(await verify({}, { ...payment, payee: ESCROW }));
    expect(error?.hint).toBeUndefined();
  });

  it.each(["5.5", "05000000", "", "-1", 5000000])("a presented amount written as %j matches nothing", async (value) => {
    const error = errorOf(await verify({}, { ...payment, amount: { ...payment.amount, value: value as string } }));
    expect(error?.code).toBe("KYP_PAYMENT_MISMATCH");
    expect(error?.message).toBe("the payment presented has no readable amount");
    expect(error?.hint).toContain("payment.amount.value");
  });

  it("an unreadable presented amount does not hide an earlier failure", async () => {
    const error = errorOf(await verify({ decision: "block", checks: [{ type: "policy.limits", result: "fail", code: "X" }] }, { ...payment, amount: { ...payment.amount, value: "5.5" } }));
    expect(error?.code).toBe("KYP_BLOCKED");
  });
});

describe("step 5: a hold", () => {
  const escrowHold = { decision: "hold" as const, checks: [{ type: "policy.limits" as const, result: "flag" as const, code: "ABOVE_REVIEW_THRESHOLD" }], hold: { route: "escrow" as const, ref: "esc-1", account: ESCROW } };
  const humanHold = { ...escrowHold, hold: { route: "human" as const, ref: "review-1" } };

  it("for a person authorizes nothing, and says which review to wait for", async () => {
    const error = errorOf(await verify(humanHold));
    expect(error?.code).toBe("KYP_HOLD_PENDING");
    expect(error?.hint).toContain("review-1");
  });

  it("to an escrow lets the funds move to the escrow account only", async () => {
    expect(await verify(escrowHold, { ...payment, payee: ESCROW })).toMatchObject({ ok: true, decision: "hold", destination: ESCROW });
    const error = errorOf(await verify(escrowHold));
    expect(error?.code).toBe("KYP_PAYMENT_MISMATCH");
    expect(error?.message).toBe("the payment is held: funds may move to the escrow account only");
    expect(error?.hint).toBe(`pay ${ESCROW} instead`);
  });
});

describe("step 5: a block", () => {
  it("names the check that failed", async () => {
    const error = errorOf(await verify({ decision: "block", checks: [{ type: "policy.limits", result: "pass" }, { type: "policy.payee", result: "fail", code: "PAYEE_NOT_ALLOWED" }] }));
    expect(error?.code).toBe("KYP_BLOCKED");
    expect(error?.hint).toBe("failed check policy.payee: PAYEE_NOT_ALLOWED");
  });
});

describe("step 4: time, at the edge of the allowed clock skew", () => {
  const skew = MAX_CLOCK_SKEW_SECONDS * 1000;
  const at = (text: string, shift: number): Date => new Date(Date.parse(text) + shift);

  it("accepts a verdict issued exactly one skew ahead, and not a millisecond more", async () => {
    expect((await verify({}, payment, at(ISSUED, -skew))).ok).toBe(true);
    expect(errorOf(await verify({}, payment, at(ISSUED, -skew - 1)))?.code).toBe("KYP_NOT_YET_VALID");
  });

  it("accepts a verdict until one skew after it expires, and not at that instant", async () => {
    expect((await verify({}, payment, at(EXPIRES, skew - 1))).ok).toBe(true);
    expect(errorOf(await verify({}, payment, at(EXPIRES, skew)))?.code).toBe("KYP_EXPIRED");
  });
});

describe("the x402 extension, read from text nobody checked", () => {
  const withInfo = (info: unknown) => ({ extensions: { kyp: { info } } });

  it("reads a requirement only when every part of it is well formed", () => {
    expect(readKypRequirement(withInfo({ required: false, minLevel: 0, evaluators: [] }))).toEqual({ required: false, minLevel: 0, evaluators: [] });
    expect(readKypRequirement(withInfo({ required: true, minLevel: 2, evaluators: ["k"] }))).toEqual({ required: true, minLevel: 2, evaluators: ["k"] });
    expect(readKypRequirement(withInfo({ required: true, minLevel: 3, evaluators: ["k"] }))).toBeUndefined();
    expect(readKypRequirement(withInfo({ required: true, minLevel: "1", evaluators: ["k"] }))).toBeUndefined();
    expect(readKypRequirement(withInfo({ required: true, minLevel: 1, evaluators: "k" }))).toBeUndefined();
    expect(readKypRequirement(withInfo({ required: true, minLevel: 1, evaluators: ["k", 7] }))).toBeUndefined();
    expect(readKypRequirement(withInfo({ required: true, minLevel: 1 }))).toBeUndefined();
  });

  it("reads nothing from an extension that is not an object", () => {
    expect(readKypRequirement({ extensions: { kyp: "yes" } })).toBeUndefined();
    expect(readKypRequirement({ extensions: { kyp: { info: "yes" } } })).toBeUndefined();
    expect(readKypVerdict({ extensions: { kyp: ["verdict"] } })).toBeUndefined();
    expect(readKypVerdict({ extensions: "kyp" })).toBeUndefined();
    expect(readKypVerdict("payload")).toBeUndefined();
  });
});
