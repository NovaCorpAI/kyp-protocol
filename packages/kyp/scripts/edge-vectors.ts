/**
 * The edges of the specification, as conformance vectors.
 *
 * A third verifier was written from the document alone (implementations/rust) and its
 * author listed 38 places where the text left a choice. Each was then put to the three
 * verifiers; where they differed the specification was made to say one thing, and the
 * answer is fixed here. Where they already agreed, the vector keeps them agreeing.
 *
 * Every verdict and report below is correctly hashed and signed with test key 1 unless
 * its description says otherwise, so the case reaches the rule it is about.
 */
import { hashBody, sha256Hex } from "../src/index.ts";
import { signHash } from "../src/crypto.ts";

type J = Record<string, unknown>;
type Code =
  | "KYP_MALFORMED" | "KYP_INCONSISTENT" | "KYP_HASH_MISMATCH" | "KYP_UNSUPPORTED_VERSION" | "KYP_UNTRUSTED_EVALUATOR"
  | "KYP_BAD_SIGNATURE" | "KYP_NOT_YET_VALID" | "KYP_EXPIRED" | "KYP_BLOCKED" | "KYP_HOLD_PENDING" | "KYP_PAYMENT_MISMATCH"
  | "KYP_OFFER_MISMATCH" | "KYP_LEVEL_TOO_LOW" | "KYP_REPLAYED";

export interface EdgeVerdictCase {
  name: string;
  description: string;
  verdict: unknown;
  context: J;
  expect: { ok: true; decision: "allow" | "hold"; destination: string } | { ok: false; code: string };
}
export interface EdgeReportCase {
  name: string;
  description: string;
  report: unknown;
  context: J;
  expect: { ok: true } | { ok: false; code: string };
}

const PAYER = "stellar:pubnet:CPAYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const PAYEE = "stellar:pubnet:GPAYEEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const ESCROW = "stellar:pubnet:CESCROWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const USDC = "stellar:pubnet/sep41:CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";

const M: Code = "KYP_MALFORMED";
const I: Code = "KYP_INCONSISTENT";
const SIG: Code = "KYP_BAD_SIGNATURE";
const UNTRUSTED: Code = "KYP_UNTRUSTED_EVALUATOR";
const MISMATCH: Code = "KYP_PAYMENT_MISMATCH";
const VERSION: Code = "KYP_UNSUPPORTED_VERSION";

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** The same bytes written with the unused bits of the last character set: not canonical base64. */
function looseBits(canonical: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const at = canonical.indexOf("=") - 1;
  return canonical.slice(0, at) + alphabet[alphabet.indexOf(canonical[at]!) + 1] + canonical.slice(at + 1);
}

export async function edgeVerdictCases(seed: Uint8Array, key: string): Promise<EdgeVerdictCase[]> {
  const amount = { value: "12500000", asset: USDC, decimals: 7 };
  const rail = { protocol: "x402", network: "stellar:pubnet" };
  const policyHash = await sha256Hex("test operator policy");
  const HEX = await sha256Hex("anything");
  const evaluator = { id: "https://evaluator.example", alg: "ed25519", key };
  const base: J = {
    v: "kyp-verdict-0",
    id: "EDGEAAAAAAAAAAAAAAAAAA",
    issuedAt: "2026-12-10T15:00:00Z",
    expiresAt: "2026-12-10T15:10:00Z",
    decision: "allow",
    level: 0,
    checks: [{ type: "policy.limits", result: "pass" }],
    evaluator,
    payer: PAYER,
    payee: { account: PAYEE },
    amount,
    rail,
    policyHash,
  };
  const payment = { payer: PAYER, payee: PAYEE, amount, rail };
  const ctx: J = { now: "2026-12-10T15:05:00Z", trustedKeys: [key], payment };
  const toEscrow: J = { ...ctx, payment: { ...payment, payee: ESCROW } };
  const paying = (over: J): J => ({ ...ctx, payment: { ...payment, amount: { ...amount, ...over } } });
  const flag = [{ type: "policy.limits", result: "flag", code: "ABOVE_REVIEW_THRESHOLD" }];
  const escrow = { route: "escrow", ref: "escrow-1", account: ESCROW };
  const withKey = (k: string): J => ({ ...base, evaluator: { ...evaluator, key: k } });
  const loose = looseBits(key);

  const cases: EdgeVerdictCase[] = [];
  const sign = async (body: unknown): Promise<J> => {
    let hash = HEX;
    try {
      hash = await hashBody(body);
    } catch {
      // a body the reference will not even hash (a fractional number): malformed before the hash matters
    }
    return { body, hash, signature: await signHash(hash, seed) };
  };
  const v = async (name: string, description: string, expect: Code | "allow" | "hold", body: unknown, context: J = ctx, envelope?: (e: J) => J): Promise<void> => {
    const signed = await sign(body);
    const destination = (context.payment as { payee: string }).payee;
    cases.push({
      name,
      description,
      verdict: envelope ? envelope(signed) : signed,
      context,
      expect: expect === "allow" || expect === "hold" ? { ok: true, decision: expect, destination } : { ok: false, code: expect },
    });
  };

  // --- the envelope (4, 4.4)
  await v("hash-uppercase", "The right digest written in upper case. `hash` is lowercase hex: this is not a verdict, rather than a hash that differs.", M, base, ctx, (e) => ({ ...e, hash: String(e.hash).toUpperCase() }));
  await v("hash-63-characters", "A `hash` one character short.", M, base, ctx, (e) => ({ ...e, hash: String(e.hash).slice(1) }));
  await v("signature-empty", "An empty `signature` is a missing field.", M, base, ctx, (e) => ({ ...e, signature: "" }));
  await v("signature-a-number", "A `signature` that is not a string.", M, base, ctx, (e) => ({ ...e, signature: 7 }));
  await v("signature-not-base64", "A `signature` that does not decode fails step 3, like any signature that does not verify.", SIG, base, ctx, (e) => ({ ...e, signature: "not base64!" }));
  await v("signature-without-padding", "The right signature with its padding removed. Padding is required.", SIG, base, ctx, (e) => ({ ...e, signature: String(e.signature).replace(/=+$/, "") }));
  await v("signature-url-alphabet", "The right signature in the URL alphabet. Only the standard alphabet is read.", SIG, base, ctx, (e) => ({ ...e, signature: String(e.signature).replace(/\+/g, "-").replace(/\//g, "_").replace(/^(.)/, "-") }));
  await v("signature-with-a-space", "The right signature with a space in front. No whitespace is skipped.", SIG, base, ctx, (e) => ({ ...e, signature: ` ${String(e.signature)}` }));
  await v("signature-63-bytes", "A signature that decodes to 63 bytes.", SIG, base, ctx, (e) => ({ ...e, signature: toBase64(fromBase64(String(e.signature)).subarray(0, 63)) }));
  await v("signature-loose-bits", "The right 64 bytes, written with the unused bits of the last character set. Base64 is canonical: one text per byte string.", SIG, base, ctx, (e) => ({ ...e, signature: looseBits(String(e.signature)) }));
  await v("envelope-unknown-field", "A fourth member next to body, hash and signature.", M, base, ctx, (e) => ({ ...e, note: "x" }));

  // --- the version (6, step 2)
  await v("other-version-unknown-field", "Another `v` and a field v0 does not know. A v0 verifier reads every document by the v0 rules: malformed comes first.", M, { ...base, v: "kyp-verdict-1", extra: 1 });
  await v("other-version-missing-field", "Another `v` without `policyHash`.", M, (({ policyHash: _omit, ...rest }) => ({ ...rest, v: "kyp-verdict-1" }))(base as { policyHash: string }));
  await v("other-version-inconsistent", "Another `v`, claiming level 2 without its checks. Inconsistent comes before step 2.", I, { ...base, v: "kyp-verdict-1", level: 2 });
  await v("other-version-wrong-hash", "Another `v` and a hash that is not the body's. Step 1 comes before step 2.", "KYP_HASH_MISMATCH", { ...base, v: "kyp-verdict-1" }, ctx, (e) => ({ ...e, hash: HEX }));
  await v("version-of-a-report", "A verdict body that names the incident report's version.", VERSION, { ...base, v: "kyp-incidents-0" });
  await v("version-a-number", "`v` is a string.", M, { ...base, v: 0 });
  await v("version-empty", "An empty `v` is a missing field, not an unknown version.", M, { ...base, v: "" });

  // --- numbers (4.1, 4.7)
  await v("level-3", "`level` is 0, 1 or 2.", M, { ...base, level: 3 });
  await v("level-negative", "A negative `level`.", M, { ...base, level: -1 });
  await v("level-a-string", "`level` written as a string.", M, { ...base, level: "0" });
  await v("decimals-38", "`decimals` at its upper bound.", "allow", { ...base, amount: { ...amount, decimals: 38 } }, paying({ decimals: 38 }));
  await v("decimals-0", "`decimals` at its lower bound: an asset with no minor unit.", "allow", { ...base, amount: { ...amount, decimals: 0 } }, paying({ decimals: 0 }));
  await v("decimals-39", "`decimals` above 38.", M, { ...base, amount: { ...amount, decimals: 39 } }, paying({ decimals: 39 }));
  await v("decimals-negative", "A negative `decimals`.", M, { ...base, amount: { ...amount, decimals: -1 } });
  await v("decimals-fractional", "A `decimals` that is not an integer. No body carries a fraction.", M, { ...base, amount: { ...amount, decimals: 1.5 } });

  // --- timestamps (4.1)
  const t = (name: string, description: string, expect: Code | "allow", over: J, now?: string): Promise<void> => v(name, description, expect, { ...base, ...over }, now ? { ...ctx, now } : ctx);
  await t("time-leap-second", "Second 60. A verdict never names a leap second.", M, { expiresAt: "2026-12-10T15:09:60Z" });
  await t("time-hour-24", "Hour 24.", M, { expiresAt: "2026-12-10T24:00:00Z" });
  await t("time-minute-60", "Minute 60.", M, { expiresAt: "2026-12-10T15:60:00Z" });
  await t("time-fraction-9-digits", "Nine digits of fraction, the most allowed.", "allow", { expiresAt: "2026-12-10T15:10:00.123456789Z" });
  await t("time-fraction-10-digits", "Ten digits of fraction.", M, { expiresAt: "2026-12-10T15:10:00.1234567890Z" });
  await t("time-fraction-empty", "A point with no digits after it.", M, { expiresAt: "2026-12-10T15:10:00.Z" });
  await t("time-lowercase", "Lowercase `t` and `z`. RFC 3339 allows them; a verdict does not.", M, { expiresAt: "2026-12-10t15:10:00z" });
  await t("time-numeric-offset", "A numeric offset, even one of zero.", M, { expiresAt: "2026-12-10T15:10:00+00:00" });
  await t("time-space-separator", "A space where the `T` goes.", M, { expiresAt: "2026-12-10 15:10:00Z" });
  await t("time-february-30", "A day that does not exist.", M, { issuedAt: "2026-02-01T00:00:00Z", expiresAt: "2026-02-30T15:10:00Z" });
  await t("time-february-29-leap-year", "February 29 of a leap year.", "allow", { issuedAt: "2028-02-29T15:00:00Z", expiresAt: "2028-02-29T15:10:00Z" }, "2028-02-29T15:05:00Z");
  await t("time-february-29-common-year", "February 29 of a year that has none.", M, { issuedAt: "2027-02-29T15:00:00Z", expiresAt: "2027-02-29T15:10:00Z" }, "2027-03-01T15:05:00Z");
  await t("time-year-0000", "Year 0000. Years run from 0001 to 9999.", M, { issuedAt: "0000-01-01T00:00:00Z" });
  await t("time-same-instant-written-twice", "`expiresAt` is `issuedAt` with a fraction of zeros: the same instant, so not later.", M, { issuedAt: "2026-12-10T15:00:00Z", expiresAt: "2026-12-10T15:00:00.000Z" });
  await t("time-one-nanosecond-later", "`expiresAt` one nanosecond after `issuedAt`. Timestamps are compared as written, to the nanosecond: a clock that only counts milliseconds would call them equal.", "allow", { issuedAt: "2026-12-10T15:00:00Z", expiresAt: "2026-12-10T15:00:00.000000001Z" }, "2026-12-10T15:00:00Z");

  // --- text fields (4.1, 4.5, 4.6, 4.7)
  await v("alg-es256", "`es256` is reserved, not supported: in v0 `alg` is `ed25519`.", M, { ...base, evaluator: { ...evaluator, alg: "es256" } });
  await v("policy-hash-uppercase", "`policyHash` in upper case.", M, { ...base, policyHash: policyHash.toUpperCase() });
  await v("policy-hash-short", "`policyHash` one character short.", M, { ...base, policyHash: policyHash.slice(1) });
  await v("offer-hash-not-hex", "`offerHash` of the right length that is not hexadecimal.", M, { ...base, offerHash: "z".repeat(64), checks: [{ type: "offer.match", result: "pass" }] });
  await v("supersedes-not-a-hash", "`supersedes` is the `hash` of a verdict.", M, { ...base, supersedes: "earlier" });
  await v("supersedes-on-a-first-allow", "`supersedes` is well formed on any decision. A verifier does not hold the earlier verdict and checks nothing about it.", "allow", { ...base, supersedes: HEX });
  await v("supersedes-on-a-hold", "The same on a hold.", "hold", { ...base, decision: "hold", checks: flag, hold: escrow, supersedes: HEX }, toEscrow);
  await v("binding-present", "`binding` is `{ type, payloadHash }`. Section 6 does not compare it with anything: that is the work of a profile (7.3).", "allow", { ...base, binding: { type: "stellar-auth", payloadHash: HEX } });
  await v("binding-another-type", "A `binding.type` this verifier has never heard of is still well formed.", "allow", { ...base, binding: { type: "evm-userop", payloadHash: HEX } });
  await v("binding-unknown-field", "A third member in `binding`.", M, { ...base, binding: { type: "stellar-auth", payloadHash: HEX, note: "x" } });
  await v("binding-without-hash", "`binding` without `payloadHash`.", M, { ...base, binding: { type: "stellar-auth" } });
  await v("binding-hash-not-hex", "`binding.payloadHash` that is not 64 hexadecimal characters.", M, { ...base, binding: { type: "stellar-auth", payloadHash: "abc" } });
  await v("amount-leading-zero", "`amount.value` with a leading zero. An integer has one spelling.", M, { ...base, amount: { ...amount, value: "012500000" } });
  await v("amount-zero", "An amount of zero is well formed. Whether to allow it is the evaluator's policy, not the format's.", "allow", { ...base, amount: { ...amount, value: "0" } }, paying({ value: "0" }));
  await v("amount-negative", "A negative amount.", M, { ...base, amount: { ...amount, value: "-1" } });
  await v("amount-plus-sign", "An amount with a plus sign.", M, { ...base, amount: { ...amount, value: "+1" } });
  await v("amount-empty", "An empty `amount.value`.", M, { ...base, amount: { ...amount, value: "" } });
  await v("amount-80-digits", "An amount far beyond 64 bits. `value` has no upper bound and is never read as a machine integer.", "allow", { ...base, amount: { ...amount, value: "9".repeat(80) } }, paying({ value: "9".repeat(80) }));
  await v("amount-other-digits", "Digits that are not ASCII 0 to 9.", M, { ...base, amount: { ...amount, value: "١٢٣" } });
  await v("asset-empty", "An empty `amount.asset`.", M, { ...base, amount: { ...amount, asset: "" } });
  await v("payer-empty", "An empty `payer`.", M, { ...base, payer: "" });
  await v("payer-not-caip", "An account that is not CAIP-10. A verifier compares accounts as text and does not parse them.", "allow", { ...base, payer: "x" }, { ...ctx, payment: { ...payment, payer: "x" } });
  await v("payee-domain-empty", "An empty `payee.domain`. An optional field is absent or has content.", M, { ...base, payee: { account: PAYEE, domain: "" } });
  await v("payee-unknown-field", "A third member in `payee`.", M, { ...base, payee: { account: PAYEE, name: "x" } });
  await v("evaluator-id-empty", "An empty `evaluator.id`.", M, { ...base, evaluator: { ...evaluator, id: "" } });
  await v("rail-protocol-empty", "An empty `rail.protocol`.", M, { ...base, rail: { ...rail, protocol: "" } });
  await v("mandate-ref-empty", "An empty `mandateRef`.", M, { ...base, mandateRef: "" });
  await v("mandate-ref-present", "`mandateRef` is any text. A verifier does not resolve it.", "allow", { ...base, mandateRef: "ap2:mandate:1" });
  await v("id-21-characters", "An `id` one character short of 22.", M, { ...base, id: "A".repeat(21) });
  await v("id-outside-alphabet", "An `id` with a `+`, which is base64 and not base64url.", M, { ...base, id: `${"A".repeat(21)}+` });
  await v("id-600-characters", "A very long `id`. v0 sets no upper bound.", "allow", { ...base, id: "A".repeat(600) });
  await v("text-lone-surrogate", "A string with half of a surrogate pair. It is not Unicode text and has no canonical form.", M, { ...base, payee: { account: PAYEE, domain: "store\ud800.example" } });

  // --- holds (4.2)
  await v("human-hold-with-account", "`hold.account` on a hold for a person is allowed and means nothing: step 5 stops first.", "KYP_HOLD_PENDING", { ...base, decision: "hold", checks: flag, hold: { route: "human", ref: "review-1", account: ESCROW } });
  await v("hold-ref-empty", "An empty `hold.ref`.", M, { ...base, decision: "hold", checks: flag, hold: { route: "human", ref: "" } });
  await v("hold-another-route", "A `hold.route` other than `human` or `escrow`.", M, { ...base, decision: "hold", checks: flag, hold: { route: "queue", ref: "r" } });
  await v("hold-with-every-check-passing", "A hold needs no check that flags. Only an `allow` is constrained by the results of its checks.", "hold", { ...base, decision: "hold", hold: escrow }, toEscrow);
  await v("hold-with-a-failed-check", "A hold that lists a failed check is consistent: the evaluator chose to hold where it could have blocked.", "hold", { ...base, decision: "hold", checks: [{ type: "policy.limits", result: "fail", code: "ABOVE_PAYMENT_CAP" }], hold: escrow }, toEscrow);
  await v("block-with-every-check-passing", "A block needs no failed check.", "KYP_BLOCKED", { ...base, decision: "block" });

  // --- checks and levels (4.3, 5)
  await v("check-code-on-a-pass", "`code` is required when a check does not pass, and allowed when it does.", "allow", { ...base, checks: [{ type: "policy.limits", result: "pass", code: "WITHIN_LIMITS" }] });
  await v("check-code-empty", "An empty `code` on a failed check is a missing one.", M, { ...base, decision: "block", checks: [{ type: "policy.limits", result: "fail", code: "" }] });
  await v("check-code-any-text", "In a verdict, `code` is any non-empty text. (An incident report is stricter: 8.1.)", "KYP_BLOCKED", { ...base, decision: "block", checks: [{ type: "policy.limits", result: "fail", code: "too much" }] });
  await v("check-type-empty", "An empty check `type`.", M, { ...base, checks: [{ type: "", result: "pass" }] });
  await v("check-unknown-field", "A fourth member in a check.", M, { ...base, checks: [{ type: "policy.limits", result: "pass", note: "x" }] });
  await v("only-an-unregistered-check", "One check, of a type under a reverse DNS prefix. `checks` is not empty, and level 0 asks for no particular type.", "allow", { ...base, checks: [{ type: "com.example.sanctions", result: "pass" }] });
  await v("unprefixed-unknown-type", "A type that is neither registered nor prefixed. A verifier ignores types it does not know and does not police the prefix.", "allow", { ...base, checks: [{ type: "anything", result: "pass" }] });
  await v("unknown-check-fails-on-an-allow", "Ignoring an unknown type means it counts toward no level. Its result still counts: an `allow` with any failed check contradicts itself.", I, { ...base, checks: [{ type: "policy.limits", result: "pass" }, { type: "com.example.sanctions", result: "fail", code: "LISTED" }] });
  await v("allow-with-a-flag", "A flag does not contradict an `allow`. Only a fail does.", "allow", { ...base, checks: [{ type: "policy.limits", result: "flag", code: "NEAR_LIMIT" }] });
  await v("level-1-on-a-flagged-payee-check", "A level says which checks ran, not how they came out: `payee.verify` that flagged still makes level 1.", "allow", { ...base, level: 1, checks: [{ type: "policy.limits", result: "pass" }, { type: "payee.verify", result: "flag", code: "NEW_DOMAIN" }] });
  await v("level-1-on-a-failed-payee-check", "The same when it failed, on a block.", "KYP_BLOCKED", { ...base, level: 1, decision: "block", checks: [{ type: "policy.limits", result: "pass" }, { type: "payee.verify", result: "fail", code: "UNKNOWN_PAYEE" }] });
  await v("level-0-with-an-intent-check", "A verdict may list more checks than its level needs.", "allow", { ...base, checks: [{ type: "policy.limits", result: "pass" }, { type: "intent.match", result: "pass" }] });
  await v("offer-check-without-offer-hash", "`offerHash` needs `offer.match`. The reverse is not required.", "allow", { ...base, checks: [{ type: "policy.limits", result: "pass" }, { type: "offer.match", result: "pass" }] });

  // --- trust and keys (4.4, 4.5; step 3)
  await v("key-loose-bits-on-both-sides", "The verdict and the trusted list carry the same non-canonical text of a key. It is trusted, as text, and then does not decode: step 3 fails on the signature.", SIG, withKey(loose), { ...ctx, trustedKeys: [loose] });
  await v("key-loose-bits-in-the-verdict", "The same 32 bytes as a trusted key, written differently. Trust compares text, never decoded bytes.", UNTRUSTED, withKey(loose));
  await v("key-loose-bits-in-the-list", "The reverse: the list holds the non-canonical text.", UNTRUSTED, base, { ...ctx, trustedKeys: [loose] });
  await v("key-not-base64-and-trusted", "A key that is on the list and does not decode.", SIG, withKey("not base64!"), { ...ctx, trustedKeys: ["not base64!"] });
  await v("key-not-base64-and-untrusted", "A key that does not decode and is not on the list: trust is asked first.", UNTRUSTED, withKey("not base64!"));
  await v("key-31-bytes-and-trusted", "A trusted key of 31 bytes.", SIG, withKey(toBase64(new Uint8Array(31).fill(1))), { ...ctx, trustedKeys: [toBase64(new Uint8Array(31).fill(1))] });
  await v("key-empty", "An empty `evaluator.key` is a missing field, even when the list holds an empty text.", M, withKey(""), { ...ctx, trustedKeys: [""] });
  await v("nobody-trusted", "An empty list of trusted keys trusts nobody.", UNTRUSTED, base, { ...ctx, trustedKeys: [] });

  // --- the payment presented, the offer, the order of the steps (6)
  await v("presented-amount-leading-zero", "The payment presented writes its amount with a leading zero. The presented amount is written as in 4.7; one that is not matches nothing.", MISMATCH, base, paying({ value: "012500000" }));
  await v("presented-amount-a-number", "The payment presented carries its amount as a JSON number.", MISMATCH, base, paying({ value: 12500000 }));
  await v("offer-held-is-empty-text", "The relying party holds an offer that is the empty text. It is still an offer held, and this verdict binds none.", "KYP_OFFER_MISMATCH", base, { ...ctx, offer: "" });
  await v("minimum-level-3", "A minimum above every level v0 defines is never met.", "KYP_LEVEL_TOO_LOW", base, { ...ctx, minLevel: 3 });
  await v("another-id-settled", "Another verdict's id has settled. Replay is about this one.", "allow", base, { ...ctx, settledIds: ["BBBBBBBBBBBBBBBBBBBBBB"] });
  await v("expired-and-for-another-payee", "Two faults: step 4 is reached before step 6.", "KYP_EXPIRED", base, { ...ctx, now: "2026-12-10T16:00:00Z", payment: { ...payment, payee: ESCROW } });
  await v("level-too-low-and-replayed", "Two faults: step 8 is reached before step 9.", "KYP_LEVEL_TOO_LOW", base, { ...ctx, minLevel: 1, settledIds: [String(base.id)] });
  await v("blocked-and-unreadable-payment", "A block shown with a payment that has no readable amount: step 5 is reached before step 6.", "KYP_BLOCKED", { ...base, decision: "block" }, paying({ value: "1.5" }));

  return cases;
}

export async function edgeReportCases(seed: Uint8Array, key: string): Promise<EdgeReportCase[]> {
  const HEX = await sha256Hex("anything");
  const ctx: J = { now: "2026-12-26T15:05:00Z", trustedKeys: [key] };
  const inc = (id: string, at: string, counts = true, over: J = {}): J => ({ id, at, code: "ABOVE_PAYMENT_CAP", kind: "stopped", counts, ...over });
  const two = [inc("inc-1", "2026-12-26T14:10:00Z"), inc("inc-2", "2026-12-26T14:40:00Z")];
  const four = [inc("i1", "2026-12-26T14:10:00Z"), inc("i2", "2026-12-26T14:20:00Z"), inc("i3", "2026-12-26T14:30:00Z"), inc("i4", "2026-12-26T14:50:00Z")];
  const rule = { watchAfter: 2, stopAfter: 4, windowMinutes: 60 };
  const base: J = {
    v: "kyp-incidents-0",
    evaluator: { id: "https://evaluator.example", alg: "ed25519", key },
    issuedAt: "2026-12-26T15:00:00Z",
    payer: PAYER,
    posture: { state: "watch", count: 2 },
    rule,
    incidents: two,
  };
  const without = (name: string, over: J = {}): J => Object.fromEntries(Object.entries({ ...base, ...over }).filter(([k]) => k !== name));
  const first = (over: J): J => ({ ...base, incidents: [inc("inc-1", "2026-12-26T14:10:00Z", true, over), two[1]] });

  const cases: EdgeReportCase[] = [];
  const r = async (name: string, description: string, expect: Code | "ok", body: unknown, context: J = ctx, envelope?: (e: J) => J): Promise<void> => {
    const hash = await hashBody(body);
    const signed: J = { body, hash, signature: await signHash(hash, seed, "kyp-incidents-0") };
    cases.push({ name, description, report: envelope ? envelope(signed) : signed, context, expect: expect === "ok" ? { ok: true } : { ok: false, code: expect } });
  };

  // --- order and time of the incidents
  await r("report-two-incidents-at-once", "Two incidents at the same instant. Oldest first means none earlier than the one before it.", "ok", { ...base, incidents: [inc("inc-1", "2026-12-26T14:10:00Z"), inc("inc-2", "2026-12-26T14:10:00Z")] });
  await r("report-incident-at-the-moment-of-issue", "An incident dated exactly at `issuedAt`.", "ok", { ...base, incidents: [two[0], inc("inc-2", "2026-12-26T15:00:00Z")] });
  await r("report-incident-after-issue", "An incident one second after `issuedAt`. No clock skew applies inside a report.", I, { ...base, incidents: [two[0], inc("inc-2", "2026-12-26T15:00:01Z")] });
  await r("report-incident-id-twice", "The same incident id twice.", I, { ...base, incidents: [inc("a", "2026-12-26T14:10:00Z"), inc("a", "2026-12-26T14:40:00Z")] });

  // --- the count
  await r("report-count-below-the-incidents-that-count", "Three incidents count and the posture says two. `count` is those inside the window; a verifier only checks that it is not above all that count.", "ok", { ...base, incidents: four.slice(0, 3) });
  await r("report-count-leaves-out-an-old-incident", "One of two counting incidents is hours outside the window: a count of one, and normal.", "ok", { ...base, posture: { state: "normal", count: 1 }, incidents: [inc("old", "2026-12-26T10:00:00Z"), inc("new", "2026-12-26T14:40:00Z")] });
  await r("report-count-includes-an-old-incident", "The same incidents with a count of two. A verifier does not recompute the window.", "ok", { ...base, incidents: [inc("old", "2026-12-26T10:00:00Z"), inc("new", "2026-12-26T14:40:00Z")] });
  await r("report-confirmed-and-not-counting", "An incident the owner confirmed that does not count. Only `dismissed` and `counts` exclude each other.", "ok", { ...base, posture: { state: "normal", count: 1 }, incidents: [inc("inc-1", "2026-12-26T14:10:00Z", false, { label: "confirmed" }), two[1]] });
  await r("report-normal-without-rule-and-a-count", "No rule: the posture is normal whatever the count.", "ok", without("rule", { posture: { state: "normal", count: 2 } }));
  await r("report-watch-without-rule", "Under watch with no rule to be watched by.", I, without("rule"));

  // --- stopped
  await r("report-stopped-below-the-rule", "Stopped with a count below `stopAfter`. A stop outlasts the window that caused it, so the count may have fallen since.", "ok", { ...base, posture: { state: "stopped", count: 2, stoppedAt: "2026-12-26T14:40:00Z" } });
  await r("report-stopped-days-ago", "Stopped six days ago, with nothing counting now.", "ok", { ...base, posture: { state: "stopped", count: 0, stoppedAt: "2026-12-20T14:40:00Z" }, incidents: [] });
  await r("report-watch-at-the-stop-threshold", "Under watch with `stopAfter` incidents. v0 does not constrain the upper side of `watch`.", "ok", { ...base, posture: { state: "watch", count: 4 }, incidents: four });
  await r("report-stopped-at-the-moment-of-issue", "`stoppedAt` equal to `issuedAt`.", "ok", { ...base, posture: { state: "stopped", count: 4, stoppedAt: "2026-12-26T15:00:00Z" }, incidents: four });
  await r("report-stopped-after-issue", "`stoppedAt` one second after `issuedAt`: a report cannot say what happened after it was written.", I, { ...base, posture: { state: "stopped", count: 4, stoppedAt: "2026-12-26T15:00:01Z" }, incidents: four });
  await r("report-stopped-at-on-a-watch", "`stoppedAt` on a payer that is not stopped.", I, { ...base, posture: { state: "watch", count: 2, stoppedAt: "2026-12-26T14:40:00Z" } });

  // --- the rule
  await r("report-rule-stops-before-it-watches", "`stopAfter` below `watchAfter`.", I, { ...base, rule: { watchAfter: 4, stopAfter: 2, windowMinutes: 60 }, posture: { state: "normal", count: 2 } });
  await r("report-rule-stops-when-it-watches", "`stopAfter` equal to `watchAfter`: the payer is stopped at once, never watched.", "ok", { ...base, rule: { watchAfter: 2, stopAfter: 2, windowMinutes: 60 }, posture: { state: "stopped", count: 2, stoppedAt: "2026-12-26T14:40:00Z" } });
  await r("report-rule-watch-after-zero", "The numbers of a rule are at least 1.", M, { ...base, rule: { ...rule, watchAfter: 0 } });
  await r("report-rule-window-zero", "A window of zero minutes.", M, { ...base, rule: { ...rule, windowMinutes: 0 } });

  // --- shape
  await r("report-count-negative", "A negative `posture.count`.", M, { ...base, posture: { state: "normal", count: -1 } });
  await r("report-without-incidents", "`incidents` is required, and is an empty list when there are none.", M, without("incidents", { posture: { state: "normal", count: 0 } }));
  await r("report-incident-id-empty", "An empty incident id.", M, first({ id: "" }));
  await r("report-code-not-upper-case", "In a report, `code` is upper case letters, digits and underscores, starting with a letter.", M, first({ code: "too much" }));
  await r("report-kind-unknown", "A `kind` other than `stopped` or `deviation`.", M, first({ kind: "note" }));
  await r("report-amount-leading-zero", "An incident amount with a leading zero.", M, first({ amount: "010" }));
  await r("report-verdict-not-a-hash", "`verdict` is the `hash` of a verdict.", M, first({ verdict: "abc" }));
  await r("report-is-a-verdict", "A verdict body signed as a report.", M, { v: "kyp-verdict-0", id: "EDGEAAAAAAAAAAAAAAAAAA", payer: PAYER });

  // --- age and clock
  await r("report-exactly-the-maximum-age", "Issued exactly `maxAgeSeconds` ago: not older.", "ok", base, { ...ctx, maxAgeSeconds: 300 });
  await r("report-one-second-too-old", "One second older than the maximum age. No clock skew applies to age.", "KYP_EXPIRED", base, { ...ctx, maxAgeSeconds: 299 });
  await r("report-maximum-age-zero", "A maximum age of zero accepts only a report issued at this instant or later.", "KYP_EXPIRED", base, { ...ctx, maxAgeSeconds: 0 });
  await r("report-sixty-seconds-ahead", "Issued exactly 60 seconds ahead of the verifier's clock: inside the skew.", "ok", base, { ...ctx, now: "2026-12-26T14:59:00Z" });
  await r("report-sixty-one-seconds-ahead", "Issued 61 seconds ahead.", "KYP_NOT_YET_VALID", base, { ...ctx, now: "2026-12-26T14:58:59Z" });

  // --- the order of the steps
  await r("report-other-version-unknown-field", "Another `v` and an unknown field: step 1 comes first.", M, { ...base, v: "kyp-incidents-1", extra: 1 });
  await r("report-other-version-inconsistent", "Another `v` on a body that contradicts itself: step 2 comes before step 3.", VERSION, { ...base, v: "kyp-incidents-1", posture: { state: "normal", count: 2 } });
  await r("report-other-version-wrong-hash", "Another `v` and a hash that is not the body's: step 2 comes before step 4.", VERSION, { ...base, v: "kyp-incidents-1" }, ctx, (e) => ({ ...e, hash: HEX }));
  await r("report-inconsistent-and-wrong-hash", "A body that contradicts itself under a hash that is not its own: step 3 comes before step 4.", I, { ...base, posture: { state: "normal", count: 2 } }, ctx, (e) => ({ ...e, hash: HEX }));
  await r("report-too-old-and-about-another-payer", "Two faults: step 8 is reached before step 9.", "KYP_EXPIRED", base, { ...ctx, maxAgeSeconds: 60, payer: PAYEE });

  return cases;
}
