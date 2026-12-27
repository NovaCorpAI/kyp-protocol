/**
 * One rule, one test. The conformance vectors fix the code a verifier answers; they cannot
 * tell which rule produced it, because many rules answer KYP_MALFORMED. Mutation testing
 * (`pnpm mutation`) showed the consequence: a rule could be deleted and another, later rule
 * would return the same code for the same document. Each row here breaks exactly one rule
 * and expects that rule's own message, so the row fails if its rule stops doing its job.
 */
import { describe, expect, it } from "vitest";
import { isVerdict, validateBody, validateIncidentReportBody, validateVerdict, verifyIncidentReport, verifyVerdict } from "../src/index.ts";
import { validateAmount } from "../src/validate.ts";
import { verifyHashSignature } from "../src/crypto.ts";

type J = Record<string, unknown>;
const HEX = "ab".repeat(32);
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

const verdictBody = (): J => ({
  v: "kyp-verdict-0",
  id: "A".repeat(22),
  issuedAt: "2026-12-10T15:00:00Z",
  expiresAt: "2026-12-10T15:10:00Z",
  decision: "allow",
  level: 0,
  checks: [{ type: "policy.limits", result: "pass" }],
  evaluator: { id: "https://evaluator.example", alg: "ed25519", key: KEY },
  payer: "stellar:testnet:CPAYER",
  payee: { account: "stellar:testnet:GPAYEE" },
  amount: { value: "5000000", asset: "stellar:testnet/sep41:CUSDC", decimals: 7 },
  rail: { protocol: "x402", network: "stellar:testnet" },
  policyHash: HEX,
});

const reportBody = (): J => ({
  v: "kyp-incidents-0",
  evaluator: { id: "https://evaluator.example", alg: "ed25519", key: KEY },
  issuedAt: "2026-12-26T15:00:00Z",
  payer: "stellar:testnet:CPAYER",
  posture: { state: "watch", count: 2 },
  rule: { watchAfter: 2, stopAfter: 4, windowMinutes: 60 },
  incidents: [
    { id: "inc-1", at: "2026-12-26T14:10:00Z", code: "ABOVE_PAYMENT_CAP", kind: "stopped", counts: true },
    { id: "inc-2", at: "2026-12-26T14:40:00Z", code: "ABOVE_PAYMENT_CAP", kind: "stopped", counts: true },
  ],
});

/** A copy of `base` with the value at `path` replaced, or removed when `value` is undefined. */
function set(base: J, path: string, value: unknown): J {
  const copy = structuredClone(base);
  const keys = path.split(".");
  let at: Record<string, unknown> = copy;
  for (const k of keys.slice(0, -1)) at = at[k] as Record<string, unknown>;
  const last = keys[keys.length - 1]!;
  if (value === undefined) delete at[last];
  else at[last] = value;
  return copy;
}

type Row = [what: string, path: string, value: unknown, message: string];

describe("the verdict body, rule by rule", () => {
  it("accepts the body every row starts from", () => {
    expect(validateBody(verdictBody())).toBeUndefined();
  });

  const malformed: Row[] = [
    ["an unknown field", "note", "x", "unknown field body.note"],
    ["no v", "v", undefined, "body.v is required"],
    ["an empty v", "v", "", "body.v is required"],
    ["a v that is not text", "v", 0, "body.v is required"],
    ["an id that is not text", "id", 7, "body.id must be base64url with at least 128 bits of entropy"],
    ["an id with a prefix outside the alphabet", "id", `+${"A".repeat(22)}`, "body.id must be base64url with at least 128 bits of entropy"],
    ["an id with a suffix outside the alphabet", "id", `${"A".repeat(22)}+`, "body.id must be base64url with at least 128 bits of entropy"],
    ["an issuedAt that is not a time", "issuedAt", "today", "body.issuedAt must be an RFC 3339 UTC timestamp"],
    ["an expiresAt that is not a time", "expiresAt", 5, "body.expiresAt must be an RFC 3339 UTC timestamp"],
    ["an expiresAt equal to issuedAt", "expiresAt", "2026-12-10T15:00:00Z", "body.expiresAt must be after body.issuedAt"],
    ["an expiresAt before issuedAt", "expiresAt", "2026-12-10T14:59:59Z", "body.expiresAt must be after body.issuedAt"],
    ["a decision outside the three", "decision", "maybe", "body.decision must be allow, hold or block"],
    ["a level of 3", "level", 3, "body.level must be 0, 1 or 2"],
    ["checks that are not a list", "checks", {}, "body.checks must not be empty"],
    ["no checks", "checks", [], "body.checks must not be empty"],
    ["a check that is not an object", "checks", ["policy.limits"], "each check must be an object"],
    ["a check that is a list", "checks", [[]], "each check must be an object"],
    ["a check with an unknown field", "checks.0.note", "x", "unknown field check.note"],
    ["a check with no type", "checks.0.type", undefined, "check.type is required"],
    ["a check with an unknown result", "checks.0.result", "maybe", "check.result must be pass, flag or fail"],
    ["a flag with no code", "checks.0.result", "flag", "check policy.limits needs a code when it does not pass"],
    ["a pass with an empty code", "checks.0.code", "", "check.code must be a string"],
    ["a pass with a code that is not text", "checks.0.code", 7, "check.code must be a string"],
    ["no evaluator", "evaluator", undefined, "body.evaluator is required"],
    ["an evaluator that is text", "evaluator", "x", "body.evaluator is required"],
    ["an evaluator with an unknown field", "evaluator.name", "x", "unknown field evaluator.name"],
    ["an evaluator with no id", "evaluator.id", undefined, "evaluator.id and evaluator.key are required"],
    ["an evaluator with no key", "evaluator.key", undefined, "evaluator.id and evaluator.key are required"],
    ["another algorithm", "evaluator.alg", "es256", "evaluator.alg must be ed25519 in v0"],
    ["no payer", "payer", undefined, "body.payer is required"],
    ["a payee that is text", "payee", "x", "body.payee.account is required"],
    ["a payee with no account", "payee.account", undefined, "body.payee.account is required"],
    ["a payee with an unknown field", "payee.name", "x", "unknown field payee.name"],
    ["an empty payee domain", "payee.domain", "", "payee.domain must be a string"],
    ["no amount", "amount", undefined, "body.amount is required"],
    ["an amount that is text", "amount", "5", "body.amount is required"],
    ["an amount with an unknown field", "amount.unit", "x", "unknown field body.amount.unit"],
    ["an amount value that is a number", "amount.value", 5, "body.amount.value must be a decimal string of an integer in minor units"],
    ["an amount value with a leading zero", "amount.value", "05", "body.amount.value must be a decimal string of an integer in minor units"],
    ["an amount with no asset", "amount.asset", undefined, "body.amount.asset is required"],
    ["decimals written as text", "amount.decimals", "7", "body.amount.decimals must be an integer between 0 and 38"],
    ["decimals with a fraction", "amount.decimals", 1.5, "body.amount.decimals must be an integer between 0 and 38"],
    ["negative decimals", "amount.decimals", -1, "body.amount.decimals must be an integer between 0 and 38"],
    ["decimals of 39", "amount.decimals", 39, "body.amount.decimals must be an integer between 0 and 38"],
    ["a rail that is text", "rail", "x402", "body.rail needs protocol and network"],
    ["a rail with no protocol", "rail.protocol", undefined, "body.rail needs protocol and network"],
    ["a rail with no network", "rail.network", undefined, "body.rail needs protocol and network"],
    ["a rail with an unknown field", "rail.version", "2", "unknown field rail.version"],
    ["a policyHash that is not text", "policyHash", 7, "body.policyHash must be lowercase hex SHA-256"],
    ["a policyHash with a prefix", "policyHash", `x${HEX}`, "body.policyHash must be lowercase hex SHA-256"],
    ["a policyHash with a suffix", "policyHash", `${HEX}x`, "body.policyHash must be lowercase hex SHA-256"],
    ["an offerHash that is not text", "offerHash", 7, "body.offerHash must be lowercase hex SHA-256"],
    ["a supersedes that is not text", "supersedes", 7, "body.supersedes must be a verdict hash"],
    ["an empty mandateRef", "mandateRef", "", "body.mandateRef must be a string"],
    ["a binding that is text", "binding", "x", "body.binding needs type and a hex payloadHash"],
    ["a binding with no type", "binding", { payloadHash: HEX }, "body.binding needs type and a hex payloadHash"],
    ["a binding whose hash is not text", "binding", { type: "stellar-auth", payloadHash: 7 }, "body.binding needs type and a hex payloadHash"],
    ["a binding whose hash is not hex", "binding", { type: "stellar-auth", payloadHash: "abc" }, "body.binding needs type and a hex payloadHash"],
    ["a binding with an unknown field", "binding", { type: "stellar-auth", payloadHash: HEX, note: "x" }, "unknown field binding.note"],
    ["a hold that is text", "hold", "human", "body.hold needs route (human or escrow) and ref"],
    ["a hold with no ref", "hold", { route: "human" }, "body.hold needs route (human or escrow) and ref"],
    ["a hold with another route", "hold", { route: "queue", ref: "r" }, "body.hold needs route (human or escrow) and ref"],
    ["a hold with an unknown field", "hold", { route: "human", ref: "r", note: "x" }, "unknown field hold.note"],
    ["a hold with an empty account", "hold", { route: "human", ref: "r", account: "" }, "hold.account must be a string"],
    ["an escrow hold with no account", "hold", { route: "escrow", ref: "r" }, "hold.account is required when hold.route is escrow"],
  ];
  it.each(malformed)("refuses %s", (_what, path, value, message) => {
    expect(validateBody(set(verdictBody(), path, value))).toMatchObject({ code: "KYP_MALFORMED", message });
  });

  it("accepts a binding with both fields, and nothing but them", () => {
    expect(validateBody(set(verdictBody(), "binding", { type: "stellar-auth", payloadHash: HEX }))).toBeUndefined();
  });

  it("refuses a body that is not a plain object", () => {
    for (const body of [null, [], "x", 7]) expect(validateBody(body)).toMatchObject({ code: "KYP_MALFORMED", message: "body must be an object" });
  });

  const payeeCheck = { type: "payee.verify", result: "pass" };
  const intentCheck = { type: "intent.match", result: "pass" };
  const inconsistent: [string, J, string][] = [
    ["a hold decision with no hold", { decision: "hold" }, "hold must be present exactly when decision is hold"],
    ["a hold on an allow", { hold: { route: "human", ref: "r" } }, "hold must be present exactly when decision is hold"],
    ["an allow with a failed check", { checks: [{ type: "policy.limits", result: "fail", code: "X" }] }, "a verdict with a failed check cannot allow (tighten only)"],
    ["an offerHash with no offer.match", { offerHash: HEX }, "offerHash requires an offer.match check"],
    ["level 1 with no payee.verify", { level: 1 }, "level 1 requires a payee.verify check"],
    ["level 2 with intent.match and no payee.verify", { level: 2, checks: [intentCheck] }, "level 1 requires a payee.verify check"],
    ["level 2 with payee.verify and no intent.match", { level: 2, checks: [payeeCheck] }, "level 2 requires an intent.match check"],
  ];
  it.each(inconsistent)("calls %s inconsistent", (_what, over, message) => {
    expect(validateBody({ ...verdictBody(), ...over })).toMatchObject({ code: "KYP_INCONSISTENT", message });
  });

  it("accepts each level with exactly the checks it asks for", () => {
    expect(validateBody({ ...verdictBody(), level: 1, checks: [payeeCheck] })).toBeUndefined();
    expect(validateBody({ ...verdictBody(), level: 2, checks: [payeeCheck, intentCheck] })).toBeUndefined();
  });

  it("names the place of a bad amount, wherever the amount is", () => {
    expect(validateAmount(undefined, "payment.amount")).toMatchObject({ message: "payment.amount is required" });
    expect(validateAmount({ value: "1", asset: "a", decimals: 7, unit: "x" }, "payment.amount")).toMatchObject({ message: "unknown field payment.amount.unit" });
    expect(validateAmount({ value: "1", asset: "a", decimals: 38 }, "payment.amount")).toBeUndefined();
    expect(validateAmount({ value: "1", asset: "a", decimals: 0 }, "payment.amount")).toBeUndefined();
  });
});

describe("the verdict envelope, rule by rule", () => {
  const envelope = (): J => ({ body: verdictBody(), hash: HEX, signature: "AA==" });

  it("accepts the envelope every row starts from", () => {
    expect(validateVerdict(envelope())).toBeUndefined();
    expect(isVerdict(envelope())).toBe(true);
    expect(isVerdict(set(envelope(), "body.level", 3))).toBe(false);
  });

  const rows: Row[] = [
    ["an unknown field", "note", "x", "unknown field verdict.note"],
    ["a hash that is not text", "hash", 7, "verdict.hash must be lowercase hex SHA-256"],
    ["a hash with a prefix", "hash", `x${HEX}`, "verdict.hash must be lowercase hex SHA-256"],
    ["a hash with a suffix", "hash", `${HEX}x`, "verdict.hash must be lowercase hex SHA-256"],
    ["an empty signature", "signature", "", "verdict.signature is required"],
    ["no signature", "signature", undefined, "verdict.signature is required"],
    ["no body", "body", undefined, "body must be an object"],
  ];
  it.each(rows)("refuses %s", async (_what, path, value, message) => {
    const input = set(envelope(), path, value);
    expect(validateVerdict(input)).toMatchObject({ code: "KYP_MALFORMED", message });
    const payment = { payer: "p", payee: "q", amount: { value: "1", asset: "a", decimals: 7 }, rail: { protocol: "x402", network: "n" } };
    expect(await verifyVerdict(input, { trustedKeys: [KEY], payment })).toMatchObject({ ok: false, error: { code: "KYP_MALFORMED", message } });
  });

  it("refuses what is not an object", () => {
    for (const input of [null, [], "x"]) expect(validateVerdict(input)).toMatchObject({ code: "KYP_MALFORMED", message: "verdict must be an object" });
  });
});

describe("the incident report body, rule by rule", () => {
  it("accepts the body every row starts from", () => {
    expect(validateIncidentReportBody(reportBody())).toBeUndefined();
  });

  const malformed: Row[] = [
    ["an unknown field", "note", "x", "unknown field body.note"],
    ["no v", "v", undefined, "body.v is required"],
    ["a v that is not text", "v", 0, "body.v is required"],
    ["an evaluator that is text", "evaluator", "x", "body.evaluator must be an object"],
    ["an evaluator with an unknown field", "evaluator.name", "x", "unknown field evaluator.name"],
    ["an evaluator with no id", "evaluator.id", undefined, "evaluator.id and evaluator.key are required"],
    ["an evaluator with no key", "evaluator.key", undefined, "evaluator.id and evaluator.key are required"],
    ["another algorithm", "evaluator.alg", "es256", "evaluator.alg must be ed25519"],
    ["an issuedAt that is not a time", "issuedAt", "today", "body.issuedAt must be an RFC 3339 UTC timestamp"],
    ["no payer", "payer", undefined, "body.payer is required"],
    ["a payer that is not text", "payer", 7, "body.payer is required"],
    ["a posture that is text", "posture", "watch", "body.posture must be an object"],
    ["a posture with an unknown field", "posture.note", "x", "unknown field posture.note"],
    ["an unknown state", "posture.state", "paused", "posture.state must be normal, watch or stopped"],
    ["a count written as text", "posture.count", "2", "posture.count must be a non negative integer"],
    ["a count with a fraction", "posture.count", 1.5, "posture.count must be a non negative integer"],
    ["a negative count", "posture.count", -1, "posture.count must be a non negative integer"],
    ["a stoppedAt that is not a time", "posture.stoppedAt", "then", "posture.stoppedAt must be an RFC 3339 UTC timestamp"],
    ["a rule that is text", "rule", "strict", "body.rule must be an object"],
    ["a rule with an unknown field", "rule.note", "x", "unknown field rule.note"],
    ["a rule with watchAfter zero", "rule.watchAfter", 0, "rule.watchAfter must be a positive integer"],
    ["a rule with no stopAfter", "rule.stopAfter", undefined, "rule.stopAfter must be a positive integer"],
    ["a rule with a window written as text", "rule.windowMinutes", "60", "rule.windowMinutes must be a positive integer"],
    ["incidents that are not a list", "incidents", {}, "body.incidents must be an array"],
    ["an incident that is text", "incidents.0", "inc-1", "each incident must be an object"],
    ["an incident that is a list", "incidents.0", [], "each incident must be an object"],
    ["an incident with an unknown field", "incidents.0.note", "x", "unknown field incident.note"],
    ["an incident with no id", "incidents.0.id", undefined, "incident.id is required"],
    ["an incident whose time is not one", "incidents.0.at", "then", "incident.at must be an RFC 3339 UTC timestamp"],
    ["an incident code that is not text", "incidents.0.code", 7, "incident.code must be an upper case code"],
    ["an incident code with a prefix", "incidents.0.code", " ABOVE", "incident.code must be an upper case code"],
    ["an incident code with a suffix", "incidents.0.code", "ABOVE ", "incident.code must be an upper case code"],
    ["an incident of an unknown kind", "incidents.0.kind", "note", "incident.kind must be stopped or deviation"],
    ["an incident whose counts is text", "incidents.0.counts", "true", "incident.counts must be true or false"],
    ["an incident with an empty payee", "incidents.0.payee", "", "incident.payee must be a string"],
    ["an incident with an asset that is not text", "incidents.0.asset", 7, "incident.asset must be a string"],
    ["an incident amount that is a number", "incidents.0.amount", 10, "incident.amount must be an integer written as a string"],
    ["an incident amount with a leading zero", "incidents.0.amount", "010", "incident.amount must be an integer written as a string"],
    ["an incident verdict that is not text", "incidents.0.verdict", 7, "incident.verdict must be a SHA-256 in lowercase hex"],
    ["an incident verdict with a prefix", "incidents.0.verdict", `x${HEX}`, "incident.verdict must be a SHA-256 in lowercase hex"],
    ["an incident verdict with a suffix", "incidents.0.verdict", `${HEX}x`, "incident.verdict must be a SHA-256 in lowercase hex"],
    ["an incident with an unknown label", "incidents.0.label", "maybe", "incident.label must be confirmed or dismissed"],
  ];
  it.each(malformed)("refuses %s", (_what, path, value, message) => {
    expect(validateIncidentReportBody(set(reportBody(), path, value))).toMatchObject({ code: "KYP_MALFORMED", message });
  });

  it("accepts a deviation, with every optional field of an incident", () => {
    const full = { id: "inc-1", at: "2026-12-26T14:10:00Z", code: "A1_B", kind: "deviation", counts: true, payee: "p", asset: "a", amount: "0", verdict: HEX, label: "confirmed" };
    expect(validateIncidentReportBody(set(reportBody(), "incidents.0", full))).toBeUndefined();
  });

  it("refuses a body that is not a plain object", () => {
    for (const body of [null, [], "x"]) expect(validateIncidentReportBody(body)).toMatchObject({ code: "KYP_MALFORMED", message: "body must be an object" });
  });

  const stopped = { state: "stopped", count: 2, stoppedAt: "2026-12-26T14:40:00Z" };
  const inconsistent: [string, (b: J) => J, string][] = [
    ["an incident id twice", (b) => set(b, "incidents.1.id", "inc-1"), "incident inc-1 appears twice"],
    ["incidents newest first", (b) => set(b, "incidents.0.at", "2026-12-26T14:50:00Z"), "incidents must be listed oldest first"],
    ["an incident after the report", (b) => set(b, "incidents.1.at", "2026-12-26T15:00:01Z"), "incident inc-2 is later than the report"],
    ["a dismissed incident that counts", (b) => set(b, "incidents.0.label", "dismissed"), "incident inc-1 is dismissed and still counts"],
    ["a count above the incidents that count", (b) => set(b, "posture.count", 3), "posture.count is larger than the incidents that count"],
    ["a stoppedAt on a watch", (b) => set(b, "posture.stoppedAt", "2026-12-26T14:40:00Z"), "posture.stoppedAt is given exactly when the payer is stopped"],
    ["a stop with no stoppedAt", (b) => set(b, "posture.state", "stopped"), "posture.stoppedAt is given exactly when the payer is stopped"],
    ["a stop after the report", (b) => set(b, "posture", { ...stopped, stoppedAt: "2026-12-26T15:00:01Z" }), "posture.stoppedAt is later than the report"],
    ["a watch with no rule", (b) => set(b, "rule", undefined), "a payer is only watched or stopped under a rule"],
    ["a stop with no rule", (b) => set(set(b, "rule", undefined), "posture", stopped), "a payer is only watched or stopped under a rule"],
    ["a rule that stops before it watches", (b) => set(set(b, "rule.stopAfter", 1), "posture", stopped), "rule.stopAfter is below rule.watchAfter"],
    ["a watch below the rule", (b) => set(b, "posture.count", 1), "the payer is under watch with fewer incidents than rule.watchAfter"],
    ["a normal payer at the rule", (b) => set(b, "posture.state", "normal"), "the payer is normal with rule.watchAfter incidents or more"],
  ];
  it.each(inconsistent)("calls %s inconsistent", (_what, change, message) => {
    expect(validateIncidentReportBody(change(reportBody()))).toMatchObject({ code: "KYP_INCONSISTENT", message });
  });

  it("reports a fault of shape before an inconsistency that comes earlier in the list", () => {
    const body = set(set(reportBody(), "incidents.0.label", "dismissed"), "incidents.1.kind", "note");
    expect(validateIncidentReportBody(body)).toMatchObject({ code: "KYP_MALFORMED", message: "incident.kind must be stopped or deviation" });
  });

  it("accepts a first incident at any time, and a normal payer just below the rule", () => {
    expect(validateIncidentReportBody(set(set(reportBody(), "posture", { state: "normal", count: 1 }), "incidents.1.counts", false))).toBeUndefined();
    expect(validateIncidentReportBody(set(reportBody(), "posture", { ...stopped, stoppedAt: "2026-12-26T15:00:00Z" }))).toBeUndefined();
  });
});

describe("the incident report envelope, rule by rule", () => {
  const envelope = (): J => ({ body: reportBody(), hash: HEX, signature: "AA==" });
  const options = { trustedKeys: [KEY], now: new Date("2026-12-26T15:05:00Z") };

  const rows: Row[] = [
    ["an unknown field", "note", "x", "unknown field report.note"],
    ["a hash that is not text", "hash", 7, "hash must be a SHA-256 in lowercase hex"],
    ["a hash with a prefix", "hash", `x${HEX}`, "hash must be a SHA-256 in lowercase hex"],
    ["a hash with a suffix", "hash", `${HEX}x`, "hash must be a SHA-256 in lowercase hex"],
    ["an empty signature", "signature", "", "signature is required"],
    ["a signature that is not text", "signature", 7, "signature is required"],
    ["no body", "body", undefined, "body must be an object"],
  ];
  it.each(rows)("refuses %s", async (_what, path, value, message) => {
    expect(await verifyIncidentReport(set(envelope(), path, value), options)).toMatchObject({ ok: false, error: { code: "KYP_MALFORMED", message } });
  });

  it("refuses what is not an object", async () => {
    for (const input of [null, [], "x"]) {
      expect(await verifyIncidentReport(input, options)).toMatchObject({ ok: false, error: { message: "a report is an object with body, hash and signature" } });
    }
  });

  it("reaches the hash only for a body that is well formed and consistent", async () => {
    expect(await verifyIncidentReport(envelope(), options)).toMatchObject({ ok: false, error: { code: "KYP_HASH_MISMATCH" } });
  });
});

describe("a signature that cannot be one", () => {
  it("is refused without asking the key, whatever is wrong with it", async () => {
    const sig64 = btoa(String.fromCharCode(...new Uint8Array(64)));
    const sig63 = btoa(String.fromCharCode(...new Uint8Array(63)));
    const key31 = btoa(String.fromCharCode(...new Uint8Array(31)));
    expect(await verifyHashSignature(HEX, sig63, KEY)).toBe(false);
    expect(await verifyHashSignature(HEX, sig64, key31)).toBe(false);
    expect(await verifyHashSignature(HEX, "not base64!", KEY)).toBe(false);
    expect(await verifyHashSignature(HEX, sig64, "not base64!")).toBe(false);
    // Well formed, of the right lengths, and simply not this key's signature.
    expect(await verifyHashSignature(HEX, sig64, KEY)).toBe(false);
  });
});
