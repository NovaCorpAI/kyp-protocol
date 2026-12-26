/**
 * Incident report (spec 8.1): what an evaluator recorded about one payer, and
 * how it treats that payer now, signed with the key that signs its verdicts.
 *
 * It lets the owner hand someone else (a store, an auditor, another evaluator)
 * a statement they can check without access to the evaluator. It says what the
 * evaluator recorded; it cannot show that nothing was left out.
 */
import { isPlainObject } from "./canonical.ts";
import { hashBody, signHash, verifyHashSignature } from "./crypto.ts";
import { kypError, KypIssueError, type KypError } from "./errors.ts";
import type { Evaluator } from "./types.ts";
import { MAX_CLOCK_SKEW_SECONDS } from "./verify.ts";

/** Version tag of the incident report format, and the prefix of what is signed. */
export const KYP_INCIDENTS_VERSION = "kyp-incidents-0";

export type ReportedPosture = "normal" | "watch" | "stopped";

/** One recorded incident. The evaluator's free text about it is not part of a report. */
export interface ReportedIncident {
  id: string;
  /** When the evaluator saw it. */
  at: string;
  /** Machine readable reason, for example `ABOVE_PAYMENT_CAP`. */
  code: string;
  /** `stopped`: a payment that was refused. `deviation`: the agent did something other than what was approved. */
  kind: "stopped" | "deviation";
  /** Whether this incident counts toward the posture. A dismissed incident does not. */
  counts: boolean;
  payee?: string;
  asset?: string;
  /** Smallest units, as an integer written as a string. */
  amount?: string;
  /** Hash of the verdict issued for that request, when there was one. */
  verdict?: string;
  /** The owner's word on it. */
  label?: "confirmed" | "dismissed";
}

export interface IncidentReportBody {
  v: typeof KYP_INCIDENTS_VERSION;
  evaluator: Evaluator;
  issuedAt: string;
  /** The account the report is about. */
  payer: string;
  posture: { state: ReportedPosture; count: number; stoppedAt?: string };
  /** The rule the posture follows. Absent: incidents are recorded and change nothing. */
  rule?: { watchAfter: number; stopAfter: number; windowMinutes: number };
  /** Oldest first. */
  incidents: ReportedIncident[];
}

export interface IncidentReport {
  body: IncidentReportBody;
  hash: string;
  signature: string;
}

const HEX_64 = /^[0-9a-f]{64}$/;
const UINT = /^(0|[1-9][0-9]*)$/;
const RFC3339_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
const CODE = /^[A-Z][A-Z0-9_]*$/;

type Problem = KypError | undefined;
const bad = (message: string): KypError => kypError("KYP_MALFORMED", message);
const inconsistent = (message: string): KypError => kypError("KYP_INCONSISTENT", message);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function timeOf(value: unknown): number | undefined {
  if (typeof value !== "string" || !RFC3339_UTC.test(value)) return undefined;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return undefined;
  return new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19) ? ms : undefined;
}

function only(obj: Record<string, unknown>, allowed: readonly string[], where: string): Problem {
  const extra = Object.keys(obj).find((k) => !allowed.includes(k));
  return extra === undefined ? undefined : bad(`unknown field ${where}.${extra}`);
}

/** Shape and internal consistency of a report body. Returns the first problem found. */
export function validateIncidentReportBody(body: unknown): Problem {
  if (!isPlainObject(body)) return bad("body must be an object");
  const extra = only(body, ["v", "evaluator", "issuedAt", "payer", "posture", "rule", "incidents"], "body");
  if (extra) return extra;
  if (!str(body.v)) return bad("body.v is required");

  const { evaluator, posture, rule, incidents } = body;
  if (!isPlainObject(evaluator)) return bad("body.evaluator must be an object");
  const evaluatorExtra = only(evaluator, ["id", "alg", "key"], "evaluator");
  if (evaluatorExtra) return evaluatorExtra;
  if (!str(evaluator.id) || !str(evaluator.key)) return bad("evaluator.id and evaluator.key are required");
  if (evaluator.alg !== "ed25519") return bad("evaluator.alg must be ed25519");

  const issuedAt = timeOf(body.issuedAt);
  if (issuedAt === undefined) return bad("body.issuedAt must be an RFC 3339 UTC timestamp");
  if (!str(body.payer)) return bad("body.payer is required");

  if (!isPlainObject(posture)) return bad("body.posture must be an object");
  const postureExtra = only(posture, ["state", "count", "stoppedAt"], "posture");
  if (postureExtra) return postureExtra;
  if (posture.state !== "normal" && posture.state !== "watch" && posture.state !== "stopped") return bad("posture.state must be normal, watch or stopped");
  if (!count(posture.count)) return bad("posture.count must be a non negative integer");
  const stoppedAt = posture.stoppedAt === undefined ? undefined : timeOf(posture.stoppedAt);
  if (posture.stoppedAt !== undefined && stoppedAt === undefined) return bad("posture.stoppedAt must be an RFC 3339 UTC timestamp");

  if (rule !== undefined) {
    if (!isPlainObject(rule)) return bad("body.rule must be an object");
    const ruleExtra = only(rule, ["watchAfter", "stopAfter", "windowMinutes"], "rule");
    if (ruleExtra) return ruleExtra;
    for (const name of ["watchAfter", "stopAfter", "windowMinutes"] as const) {
      if (!count(rule[name]) || rule[name] === 0) return bad(`rule.${name} must be a positive integer`);
    }
  }

  if (!Array.isArray(incidents)) return bad("body.incidents must be an array");
  const ids = new Set<string>();
  let previous = -Infinity;
  let counted = 0;
  let late: Problem;
  for (const incident of incidents as unknown[]) {
    if (!isPlainObject(incident)) return bad("each incident must be an object");
    const incidentExtra = only(incident, ["id", "at", "code", "kind", "counts", "payee", "asset", "amount", "verdict", "label"], "incident");
    if (incidentExtra) return incidentExtra;
    if (!str(incident.id)) return bad("incident.id is required");
    const at = timeOf(incident.at);
    if (at === undefined) return bad("incident.at must be an RFC 3339 UTC timestamp");
    if (typeof incident.code !== "string" || !CODE.test(incident.code)) return bad("incident.code must be an upper case code");
    if (incident.kind !== "stopped" && incident.kind !== "deviation") return bad("incident.kind must be stopped or deviation");
    if (typeof incident.counts !== "boolean") return bad("incident.counts must be true or false");
    for (const name of ["payee", "asset"] as const) {
      if (incident[name] !== undefined && !str(incident[name])) return bad(`incident.${name} must be a string`);
    }
    if (incident.amount !== undefined && (typeof incident.amount !== "string" || !UINT.test(incident.amount))) return bad("incident.amount must be an integer written as a string");
    if (incident.verdict !== undefined && (typeof incident.verdict !== "string" || !HEX_64.test(incident.verdict))) return bad("incident.verdict must be a SHA-256 in lowercase hex");
    if (incident.label !== undefined && incident.label !== "confirmed" && incident.label !== "dismissed") return bad("incident.label must be confirmed or dismissed");

    if (ids.has(incident.id)) late ??= inconsistent(`incident ${incident.id} appears twice`);
    ids.add(incident.id);
    if (at < previous) late ??= inconsistent("incidents must be listed oldest first");
    previous = at;
    if (at > issuedAt) late ??= inconsistent(`incident ${incident.id} is later than the report`);
    if (incident.counts && incident.label === "dismissed") late ??= inconsistent(`incident ${incident.id} is dismissed and still counts`);
    if (incident.counts) counted++;
  }
  // Shape first: an inconsistency is only reported for a report that is well formed throughout.
  if (late) return late;

  if (posture.count > counted) return inconsistent("posture.count is larger than the incidents that count");
  if ((posture.state === "stopped") !== (stoppedAt !== undefined)) return inconsistent("posture.stoppedAt is given exactly when the payer is stopped");
  if (stoppedAt !== undefined && stoppedAt > issuedAt) return inconsistent("posture.stoppedAt is later than the report");
  if (posture.state !== "normal" && rule === undefined) return inconsistent("a payer is only watched or stopped under a rule");
  if (rule !== undefined && isPlainObject(rule)) {
    const { watchAfter, stopAfter } = rule as { watchAfter: number; stopAfter: number };
    if (stopAfter < watchAfter) return inconsistent("rule.stopAfter is below rule.watchAfter");
    if (posture.state === "watch" && posture.count < watchAfter) return inconsistent("the payer is under watch with fewer incidents than rule.watchAfter");
    if (posture.state === "normal" && posture.count >= watchAfter) return inconsistent("the payer is normal with rule.watchAfter incidents or more");
  }
  return undefined;
}

/**
 * Hashes and signs a report body with the evaluator's 32 byte Ed25519 seed.
 * The signed message is `kyp-incidents-0`, a line feed and the hash, so a
 * report signature can never pass as a verdict signature or the reverse.
 */
export async function signIncidentReport(body: IncidentReportBody, seed: Uint8Array): Promise<IncidentReport> {
  const problem = validateIncidentReportBody(body) ?? (body.v === KYP_INCIDENTS_VERSION ? undefined : kypError("KYP_UNSUPPORTED_VERSION", `this package signs ${KYP_INCIDENTS_VERSION}`));
  if (problem) throw new KypIssueError(problem);
  const hash = await hashBody(body);
  return { body, hash, signature: await signHash(hash, seed, KYP_INCIDENTS_VERSION) };
}

export interface VerifyIncidentReportOptions {
  /** Base64 public keys of the evaluators this party trusts. */
  trustedKeys: readonly string[];
  /** The account the report must be about. */
  payer?: string;
  /** Oldest report accepted, in seconds. Without it, age is not checked. */
  maxAgeSeconds?: number;
  now?: Date;
}

export type VerifyIncidentReportResult = { ok: true; report: IncidentReport } | { ok: false; error: KypError };

/**
 * Tells whether a report is what a trusted evaluator signed, about the payer
 * asked for and recent enough. Never throws on a bad report.
 */
export async function verifyIncidentReport(input: unknown, options: VerifyIncidentReportOptions): Promise<VerifyIncidentReportResult> {
  const fail = (...args: Parameters<typeof kypError>): VerifyIncidentReportResult => ({ ok: false, error: kypError(...args) });
  if (!isPlainObject(input)) return fail("KYP_MALFORMED", "a report is an object with body, hash and signature");
  const extra = only(input, ["body", "hash", "signature"], "report");
  if (extra) return { ok: false, error: extra };
  if (typeof input.hash !== "string" || !HEX_64.test(input.hash)) return fail("KYP_MALFORMED", "hash must be a SHA-256 in lowercase hex");
  if (!str(input.signature)) return fail("KYP_MALFORMED", "signature is required");
  const problem = validateIncidentReportBody(input.body);
  if (problem?.code === "KYP_MALFORMED") return { ok: false, error: problem };
  const report = input as unknown as IncidentReport;
  const { body } = report;
  if (body.v !== KYP_INCIDENTS_VERSION) return fail("KYP_UNSUPPORTED_VERSION", `this verifier reads ${KYP_INCIDENTS_VERSION}`);
  if (problem) return { ok: false, error: problem };
  if ((await hashBody(body)) !== report.hash) return fail("KYP_HASH_MISMATCH", "hash is not the SHA-256 of the canonical body");
  if (!options.trustedKeys.includes(body.evaluator.key)) return fail("KYP_UNTRUSTED_EVALUATOR", "the evaluator key is not one this party trusts", "trust comes from your own list, never from the key a report carries");
  if (!(await verifyHashSignature(report.hash, report.signature, body.evaluator.key, KYP_INCIDENTS_VERSION))) return fail("KYP_BAD_SIGNATURE", "the signature does not verify");
  const now = (options.now ?? new Date()).getTime();
  const issuedAt = Date.parse(body.issuedAt);
  if (issuedAt > now + MAX_CLOCK_SKEW_SECONDS * 1000) return fail("KYP_NOT_YET_VALID", "the report is dated in the future");
  if (options.maxAgeSeconds !== undefined && issuedAt < now - options.maxAgeSeconds * 1000) return fail("KYP_EXPIRED", "the report is older than this party accepts", "ask the owner for a fresh one");
  if (options.payer !== undefined && options.payer !== body.payer) return fail("KYP_PAYMENT_MISMATCH", "the report is about another account");
  return { ok: true, report };
}
