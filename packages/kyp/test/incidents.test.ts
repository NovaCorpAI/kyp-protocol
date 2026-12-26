import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildIncidentVectors, INCIDENT_VECTORS_PATH } from "../scripts/gen-incident-vectors.ts";
import { KypIssueError, publicKeyFromSeed, signIncidentReport, validateIncidentReportBody, verifyIncidentReport, verifyVerdict, type IncidentReportBody } from "../src/index.ts";

interface VectorFile {
  cases: { name: string; report: unknown; context: { now: string; trustedKeys: string[]; payer?: string; maxAgeSeconds?: number }; expect: { ok: boolean; code?: string } }[];
}
const vectors = JSON.parse(readFileSync(INCIDENT_VECTORS_PATH, "utf8")) as VectorFile;

describe("incident report vectors", () => {
  it("the committed file is what the generator produces", async () => {
    expect(JSON.parse(JSON.stringify(await buildIncidentVectors()))).toEqual(vectors);
  });

  it.each(vectors.cases)("$name", async (c) => {
    const result = await verifyIncidentReport(c.report, {
      now: new Date(c.context.now),
      trustedKeys: c.context.trustedKeys,
      ...(c.context.payer !== undefined && { payer: c.context.payer }),
      ...(c.context.maxAgeSeconds !== undefined && { maxAgeSeconds: c.context.maxAgeSeconds }),
    });
    if (c.expect.ok) expect(result.ok).toBe(true);
    else expect(result).toMatchObject({ ok: false, error: { code: c.expect.code } });
  });
});

describe("incident report", () => {
  const seed = new Uint8Array(32).fill(7);
  const body = async (): Promise<IncidentReportBody> => ({
    v: "kyp-incidents-0",
    evaluator: { id: "urn:kyp:evaluator:test", alg: "ed25519", key: await publicKeyFromSeed(seed) },
    issuedAt: "2026-12-26T15:00:00Z",
    payer: "stellar:testnet:GPAYER",
    posture: { state: "normal", count: 1 },
    rule: { watchAfter: 2, stopAfter: 4, windowMinutes: 60 },
    incidents: [{ id: "inc-1", at: "2026-12-26T14:00:00Z", code: "ABOVE_PAYMENT_CAP", kind: "stopped", counts: true }],
  });
  const now = new Date("2026-12-26T15:01:00Z");

  it("signs a report its own verifier accepts", async () => {
    const b = await body();
    const report = await signIncidentReport(b, seed);
    expect(await verifyIncidentReport(report, { trustedKeys: [b.evaluator.key], now })).toEqual({ ok: true, report });
  });

  it("survives a trip through JSON", async () => {
    const b = await body();
    const wire = JSON.parse(JSON.stringify(await signIncidentReport(b, seed))) as unknown;
    expect((await verifyIncidentReport(wire, { trustedKeys: [b.evaluator.key], now })).ok).toBe(true);
  });

  it("refuses to sign a body a verifier would reject", async () => {
    const b = await body();
    await expect(signIncidentReport({ ...b, posture: { state: "watch", count: 1 } }, seed)).rejects.toBeInstanceOf(KypIssueError);
    await expect(signIncidentReport({ ...b, v: "kyp-incidents-9" as "kyp-incidents-0" }, seed)).rejects.toMatchObject({ code: "KYP_UNSUPPORTED_VERSION" });
  });

  it("a report is not a verdict", async () => {
    const b = await body();
    const report = await signIncidentReport(b, seed);
    const result = await verifyVerdict(report, { trustedKeys: [b.evaluator.key], now, payment: { payer: b.payer, payee: "stellar:testnet:GSTORE", amount: { value: "1", asset: "a", decimals: 7 }, rail: { protocol: "x402", network: "stellar:testnet" } } });
    expect(result).toMatchObject({ ok: false, error: { code: "KYP_MALFORMED" } });
  });

  it.each([
    ["not an object", 7],
    ["an array", []],
    ["no body", { hash: "0".repeat(64), signature: "x" }],
    ["a hash that is not hex", { body: {}, hash: "zz", signature: "x" }],
    ["an extra member beside the body", { body: {}, hash: "0".repeat(64), signature: "x", note: "y" }],
  ])("never throws on %s", async (_name, input) => {
    expect(await verifyIncidentReport(input, { trustedKeys: [] })).toMatchObject({ ok: false, error: { code: "KYP_MALFORMED" } });
  });

  it.each([
    ["a date that does not exist", { issuedAt: "2026-02-30T10:00:00Z" }, "KYP_MALFORMED"],
    ["an algorithm other than ed25519", { evaluator: { id: "x", alg: "es256", key: "k" } }, "KYP_MALFORMED"],
    ["a rule with a zero", { rule: { watchAfter: 0, stopAfter: 4, windowMinutes: 60 } }, "KYP_MALFORMED"],
    ["a count that is not an integer", { posture: { state: "normal", count: 0.5 } }, "KYP_MALFORMED"],
    ["an incident later than the report", { incidents: [{ id: "a", at: "2026-12-26T16:00:00Z", code: "X", kind: "stopped", counts: false }], posture: { state: "normal", count: 0 } }, "KYP_INCONSISTENT"],
    ["the same incident twice", { incidents: [1, 2].map(() => ({ id: "a", at: "2026-12-26T14:00:00Z", code: "X", kind: "stopped", counts: false })), posture: { state: "normal", count: 0 } }, "KYP_INCONSISTENT"],
    ["a watched payer with no rule", { rule: undefined, posture: { state: "watch", count: 1 } }, "KYP_INCONSISTENT"],
    ["a rule that stops before it watches", { rule: { watchAfter: 5, stopAfter: 2, windowMinutes: 60 } }, "KYP_INCONSISTENT"],
    ["a moment of stopping on a payer that is not stopped", { posture: { state: "normal", count: 1, stoppedAt: "2026-12-26T14:00:00Z" } }, "KYP_INCONSISTENT"],
  ])("rejects %s", async (_name, change, code) => {
    const changed = Object.fromEntries(Object.entries({ ...(await body()), ...change }).filter(([, v]) => v !== undefined));
    expect(validateIncidentReportBody(changed)).toMatchObject({ code });
  });
});
