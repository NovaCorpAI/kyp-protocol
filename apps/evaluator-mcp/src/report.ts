/**
 * The owner's signed statement about one payer (spec 8.1): the incidents this
 * evaluator recorded and how it treats the payer now, signed with the key
 * that signs its verdicts. Anyone who trusts that key can check it without
 * reaching the evaluator.
 *
 * Left out on purpose: the evaluator's free text about each incident and the
 * review references. They are the owner's working notes, not evidence.
 */
import { signIncidentReport, type IncidentReport, type ReportedIncident } from "kyp-protocol";
import { INCIDENTS, postureOf, type IncidentStore } from "./incidents.ts";
import { parsePolicy } from "./policy.ts";

export interface ReportSigner {
  /** The evaluator's 32 byte Ed25519 seed. */
  seed: Uint8Array;
  /** Its base64 public key. */
  key: string;
  /** How relying parties name this evaluator. */
  id: string;
}

export class ReportError extends Error {
  readonly code = "PAYER_NOT_SERVED";
  readonly hint = "kyp-evaluator incidents lists the payers";
}

/** Builds and signs the report for one payer of the policy, as of `now`. */
export async function incidentExport(store: IncidentStore, policyText: string, payer: string, signer: ReportSigner, now: Date = new Date()): Promise<IncidentReport> {
  const policy = parsePolicy(policyText);
  if (!policy.payers.includes(payer)) throw new ReportError("the policy does not name that payer");
  const at = now.getTime();
  const resumed = Math.max(0, ...store.resumes().filter((r) => r.payer === payer).map((r) => Date.parse(r.at)));
  const incidents: ReportedIncident[] = store
    .list()
    .filter((i) => i.payer === payer && Date.parse(i.at) <= at)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((i) => ({
      id: i.id,
      at: i.at,
      code: i.code,
      kind: i.kind,
      // The same three conditions the posture counts by: the code counts, the owner did not dismiss it, and it came after the last resume.
      counts: policy.posture !== undefined && INCIDENTS[i.code].counts && i.label !== "dismissed" && Date.parse(i.at) > resumed,
      ...(i.payee !== undefined && { payee: i.payee }),
      ...(i.asset !== undefined && { asset: i.asset }),
      ...(i.amount !== undefined && { amount: i.amount }),
      ...(i.verdict !== undefined && { verdict: i.verdict }),
      ...(i.label !== undefined && { label: i.label }),
    }));
  const posture = postureOf(store, payer, policy.posture, at);
  return signIncidentReport(
    {
      v: "kyp-incidents-0",
      evaluator: { id: signer.id, alg: "ed25519", key: signer.key },
      issuedAt: now.toISOString(),
      payer,
      posture: { state: posture.state, count: posture.count, ...(posture.stoppedAt !== undefined && { stoppedAt: posture.stoppedAt }) },
      ...(policy.posture && { rule: { watchAfter: policy.posture.watchAfter, stopAfter: policy.posture.stopAfter, windowMinutes: policy.posture.windowMinutes } }),
      incidents,
    },
    signer.seed,
  );
}
