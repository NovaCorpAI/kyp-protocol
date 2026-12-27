/**
 * Builds the conformance vectors of the incident report (spec 8.1) in
 * /vectors/kyp-incidents-0.json. Same test keys as the verdict vectors, so
 * anyone can rebuild the file byte for byte. Never trust them anywhere.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hashBody, publicKeyFromSeed, sha256Hex, signIncidentReport, type IncidentReport, type IncidentReportBody } from "../src/index.ts";
import { signHash } from "../src/crypto.ts";
import { edgeReportCases } from "./edge-vectors.ts";

const hexToBytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));

interface Case {
  name: string;
  description: string;
  report: unknown;
  context: { now: string; trustedKeys: string[]; payer?: string; maxAgeSeconds?: number };
  expect: { ok: true } | { ok: false; code: string };
}

export async function buildIncidentVectors(): Promise<unknown> {
  const seedHex = await sha256Hex("kyp-verdict-0 test evaluator 1");
  const otherSeedHex = await sha256Hex("kyp-verdict-0 test evaluator 2");
  const seed = hexToBytes(seedHex);
  const key = await publicKeyFromSeed(seed);
  const otherKey = await publicKeyFromSeed(hexToBytes(otherSeedHex));

  const PAYER = "stellar:pubnet:CPAYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const PAYEE = "stellar:pubnet:GPAYEEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const USDC = "stellar:pubnet/sep41:CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
  const now = "2026-12-26T15:05:00Z";
  const context = { now, trustedKeys: [key] };

  const base: IncidentReportBody = {
    v: "kyp-incidents-0",
    evaluator: { id: "https://evaluator.example", alg: "ed25519", key },
    issuedAt: "2026-12-26T15:00:00Z",
    payer: PAYER,
    posture: { state: "watch", count: 2 },
    rule: { watchAfter: 2, stopAfter: 4, windowMinutes: 60 },
    incidents: [
      { id: "inc-1", at: "2026-12-26T14:10:00Z", code: "ABOVE_PAYMENT_CAP", kind: "stopped", counts: true, payee: PAYEE, asset: USDC, amount: "80000000", verdict: await sha256Hex("verdict one") },
      { id: "inc-2", at: "2026-12-26T14:20:00Z", code: "PAYEE_NOT_ALLOWED", kind: "stopped", counts: false, payee: PAYEE, asset: USDC, amount: "10000000", label: "dismissed" },
      { id: "inc-3", at: "2026-12-26T14:40:00Z", code: "REVIEW_REJECTED", kind: "stopped", counts: true, payee: PAYEE, asset: USDC, amount: "30000000", label: "confirmed" },
    ],
  };
  const sign = (body: IncidentReportBody): Promise<IncidentReport> => signIncidentReport(body, seed);
  /** Signs a body the reference would refuse to sign, to show a verifier must refuse it too. */
  const force = async (body: unknown): Promise<unknown> => {
    const hash = await hashBody(body);
    return { body, hash, signature: await signHash(hash, seed, "kyp-incidents-0") };
  };
  const good = await sign(base);

  const cases: Case[] = [
    { name: "report-under-watch", description: "two incidents count, one was dismissed: under watch", report: good, context, expect: { ok: true } },
    {
      name: "report-normal-without-rule",
      description: "no rule: incidents are recorded and the posture stays normal",
      report: await sign({ v: base.v, evaluator: base.evaluator, issuedAt: base.issuedAt, payer: PAYER, posture: { state: "normal", count: 0 }, incidents: [] }),
      context,
      expect: { ok: true },
    },
    {
      name: "report-stopped",
      description: "four incidents inside one window: stopped, with the moment it tipped",
      report: await sign({
        ...base,
        posture: { state: "stopped", count: 4, stoppedAt: "2026-12-26T14:50:00Z" },
        incidents: [
          ...base.incidents.map((i) => (i.id === "inc-2" ? { id: i.id, at: i.at, code: i.code, kind: i.kind, counts: true } : i)),
          { id: "inc-4", at: "2026-12-26T14:50:00Z", code: "AGENT_UNDER_WATCH", kind: "stopped", counts: true },
        ],
      }),
      context,
      expect: { ok: true },
    },
    { name: "report-for-the-payer-asked", description: "the relying party names the payer", report: good, context: { ...context, payer: PAYER }, expect: { ok: true } },
    { name: "report-about-another-payer", description: "a good report, about someone else", report: good, context: { ...context, payer: PAYEE }, expect: { ok: false, code: "KYP_PAYMENT_MISMATCH" } },
    { name: "report-too-old", description: "five minutes old where one minute is accepted", report: good, context: { ...context, maxAgeSeconds: 60 }, expect: { ok: false, code: "KYP_EXPIRED" } },
    { name: "report-from-the-future", description: "dated after the verifier's clock plus skew", report: good, context: { ...context, now: "2026-12-26T14:00:00Z" }, expect: { ok: false, code: "KYP_NOT_YET_VALID" } },
    { name: "report-untrusted-evaluator", description: "the key is not on the relying party's list", report: good, context: { ...context, trustedKeys: [otherKey] }, expect: { ok: false, code: "KYP_UNTRUSTED_EVALUATOR" } },
    { name: "report-body-changed", description: "an incident removed after signing", report: { ...good, body: { ...base, incidents: base.incidents.filter((i) => i.id !== "inc-2") } }, context, expect: { ok: false, code: "KYP_HASH_MISMATCH" } },
    {
      name: "report-signed-as-a-verdict",
      description: "the signature is over the verdict prefix: it must not verify as a report",
      report: { body: base, hash: good.hash, signature: await signHash(good.hash, seed) },
      context,
      expect: { ok: false, code: "KYP_BAD_SIGNATURE" },
    },
    { name: "report-other-version", description: "a version this verifier does not read", report: await force({ ...base, v: "kyp-incidents-1" }), context, expect: { ok: false, code: "KYP_UNSUPPORTED_VERSION" } },
    { name: "report-unknown-field", description: "free text is not part of a report", report: await force({ ...base, note: "nothing to see" }), context, expect: { ok: false, code: "KYP_MALFORMED" } },
    { name: "report-amount-as-number", description: "an amount is an integer written as a string", report: await force({ ...base, incidents: [{ ...base.incidents[0], amount: 80000000 }] }), context, expect: { ok: false, code: "KYP_MALFORMED" } },
    { name: "report-count-above-incidents", description: "the posture counts more incidents than the report lists", report: await force({ ...base, posture: { state: "watch", count: 3 } }), context, expect: { ok: false, code: "KYP_INCONSISTENT" } },
    { name: "report-dismissed-still-counts", description: "a dismissed incident cannot count", report: await force({ ...base, incidents: base.incidents.map((i) => ({ ...i, counts: true })) }), context, expect: { ok: false, code: "KYP_INCONSISTENT" } },
    { name: "report-normal-above-the-rule", description: "two incidents count and the rule watches after two: not normal", report: await force({ ...base, posture: { state: "normal", count: 2 } }), context, expect: { ok: false, code: "KYP_INCONSISTENT" } },
    { name: "report-stopped-without-moment", description: "a stopped payer carries the moment it was stopped", report: await force({ ...base, posture: { state: "stopped", count: 2 } }), context, expect: { ok: false, code: "KYP_INCONSISTENT" } },
    { name: "report-newest-first", description: "incidents are listed oldest first", report: await force({ ...base, incidents: [...base.incidents].reverse() }), context, expect: { ok: false, code: "KYP_INCONSISTENT" } },
  ];

  return {
    format: "kyp-vectors-0",
    spec: "kyp-incidents-0",
    warning: "Test keys derived from public strings. Never trust them outside these vectors.",
    keys: { evaluator1: { seedDerivation: 'sha256("kyp-verdict-0 test evaluator 1")', seedHex, publicKey: key }, evaluator2: { seedDerivation: 'sha256("kyp-verdict-0 test evaluator 2")', seedHex: otherSeedHex, publicKey: otherKey } },
    cases: [...cases, ...(await edgeReportCases(seed, key))],
  };
}

export const INCIDENT_VECTORS_PATH = fileURLToPath(new URL("../../../vectors/kyp-incidents-0.json", import.meta.url));

if (import.meta.main) {
  writeFileSync(INCIDENT_VECTORS_PATH, `${JSON.stringify(await buildIncidentVectors(), null, 2)}\n`);
  console.log(`wrote ${INCIDENT_VECTORS_PATH}`);
}
