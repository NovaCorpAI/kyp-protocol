import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { command, INCIDENT_VECTORS_PATH, reference, runConformance, runReportConformance, VECTORS_PATH } from "../scripts/conformance.ts";
import { kypRequirementExtension, kypVerdictExtension, type Verdict } from "../src/index.ts";

const file = (name: string): Record<string, unknown> => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../spec/schema/${name}`, import.meta.url)), "utf8")) as Record<string, unknown>;
const vectors = JSON.parse(readFileSync(VECTORS_PATH, "utf8")) as { cases: { name: string; verdict: unknown; expect: { ok: boolean; code?: string } }[] };

describe("conformance runner", () => {
  it("the reference verifier passes every vector", async () => {
    const results = await runConformance(reference);
    expect(results.filter((r) => !r.pass)).toEqual([]);
    expect(results.length).toBeGreaterThan(vectors.cases.length);
  });

  it("an implementation that accepts everything fails, and the report names the vectors", async () => {
    const results = await runConformance(async (request) => (request.kind === "verify" ? { ok: true, decision: "allow", destination: request.context.payment.payee } : { canonical: "", sha256: "" }));
    const failed = results.filter((r) => !r.pass).map((r) => r.name);
    expect(failed).toContain("tampered-amount");
    expect(failed).toContain("block");
    expect(failed).not.toContain("allow-valid");
  });

  it("drives an implementation behind a command", async () => {
    const adapter = fileURLToPath(new URL("../scripts/conformance-adapter.ts", import.meta.url));
    const run = command(`"${process.execPath}" "${adapter}"`);
    expect(await run({ kind: "canonicalize", input: { b: 1, a: "x" } })).toEqual({ canonical: '{"a":"x","b":1}', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const first = vectors.cases[0]!;
    expect(await run({ kind: "verify", verdict: first.verdict, context: (first as unknown as { context: never }).context })).toMatchObject({ ok: true });
    expect(await command("exit 3")({ kind: "canonicalize", input: 1 })).toMatchObject({ error: expect.stringContaining("exit 3") });
  }, 30_000);
});

describe("conformance runner, incident reports", () => {
  const reports = JSON.parse(readFileSync(INCIDENT_VECTORS_PATH, "utf8")) as { cases: { name: string; report: unknown; context: never; expect: { ok: boolean; code?: string } }[] };

  it("the reference verifier passes every report vector", async () => {
    const results = await runReportConformance(reference);
    expect(results.filter((r) => !r.pass)).toEqual([]);
    expect(results).toHaveLength(reports.cases.length);
  });

  it("an implementation that accepts every report fails, and the report names the vectors", async () => {
    const failed = (await runReportConformance(async () => ({ ok: true }))).filter((r) => !r.pass).map((r) => r.name);
    expect(failed).toContain("report-signed-as-a-verdict");
    expect(failed).toContain("report-body-changed");
    expect(failed).not.toContain("report-under-watch");
  });

  it("drives an implementation behind a command", async () => {
    const adapter = fileURLToPath(new URL("../scripts/conformance-adapter.ts", import.meta.url));
    const run = command(`"${process.execPath}" "${adapter}"`);
    const first = reports.cases[0]!;
    expect(await run({ kind: "verify-report", report: first.report, context: first.context })).toEqual({ ok: true });
  }, 30_000);

  describe("published JSON Schema of the report", () => {
    const valid = new Ajv2020({ allErrors: true }).compile(file("kyp-incidents-0.schema.json"));
    // Rules of section 8.1 that compare values: a schema cannot state them.
    const BEYOND_SCHEMA = new Set([
      "report-count-above-incidents", "report-normal-above-the-rule", "report-newest-first", "report-incident-after-issue",
      "report-incident-id-twice", "report-stopped-after-issue", "report-rule-stops-before-it-watches", "report-inconsistent-and-wrong-hash",
    ]);
    const SHAPE = new Set(["KYP_MALFORMED", "KYP_INCONSISTENT", "KYP_UNSUPPORTED_VERSION"]);

    it.each(reports.cases.filter((c) => !BEYOND_SCHEMA.has(c.name)))("agrees with the verifier on the shape of $name", (c) => {
      expect(valid(c.report)).toBe(!SHAPE.has(c.expect.code ?? ""));
    });

    it.each(reports.cases.filter((c) => BEYOND_SCHEMA.has(c.name)))("passes $name, which only a verifier can refuse", (c) => {
      expect(valid(c.report)).toBe(true);
      expect(c.expect.code).toBe("KYP_INCONSISTENT");
    });
  });
});

describe("published JSON Schema", () => {
  const ajv = new Ajv2020({ allErrors: true });
  const verdictSchema = file("kyp-verdict-0.schema.json");
  const valid = ajv.compile(verdictSchema);
  // What a verifier refuses before it looks at hash, key, time or payment (spec 6, step 0 and 2).
  const SHAPE = new Set(["KYP_MALFORMED", "KYP_INCONSISTENT", "KYP_UNSUPPORTED_VERSION"]);

  // Rules of section 4 that compare two fields or need a calendar: a schema cannot state them.
  // Unicode well-formedness is also beyond it: a schema sees the text after it was decoded.
  const BEYOND_SCHEMA = new Set([
    "expires-not-after-issued", "duplicate-check-type", "impossible-date", "time-february-30", "time-february-29-common-year",
    "time-same-instant-written-twice", "text-lone-surrogate",
  ]);
  // The schema fixes `v`, so it refuses another version outright, where a verifier reaches the hash first.
  const VERSION_FIRST = new Set(["other-version-wrong-hash"]);

  it.each(vectors.cases.filter((c) => !BEYOND_SCHEMA.has(c.name) && !VERSION_FIRST.has(c.name)))("agrees with the verifier on the shape of $name", (c) => {
    expect(valid(c.verdict)).toBe(!SHAPE.has(c.expect.code ?? ""));
  });

  it.each(vectors.cases.filter((c) => VERSION_FIRST.has(c.name)))("refuses $name for its version, before a verifier would", (c) => {
    expect(valid(c.verdict)).toBe(false);
    expect(c.expect.code).toBe("KYP_HASH_MISMATCH");
  });

  it.each(vectors.cases.filter((c) => BEYOND_SCHEMA.has(c.name)))("passes $name, which only a verifier can refuse", (c) => {
    expect(valid(c.verdict)).toBe(true);
    expect(c.expect.code).toBe("KYP_MALFORMED");
  });

  it("covers the x402 extension shapes the package emits", () => {
    const extension = ajv.addSchema(verdictSchema, "kyp-verdict-0.schema.json").compile(file("kyp-x402-extension-0.schema.json"));
    expect(extension(kypRequirementExtension({ required: true, minLevel: 0, evaluators: ["key"] }).info)).toBe(true);
    expect(extension(kypVerdictExtension(vectors.cases[0]!.verdict as Verdict).info)).toBe(true);
    expect(extension({ required: true, minLevel: 0, evaluators: [] })).toBe(false);
    expect(extension({ verdict: { body: {}, hash: "x", signature: "y" } })).toBe(false);
  });
});
