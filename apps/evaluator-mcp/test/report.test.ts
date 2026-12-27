import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { publicKeyFromSeed, verifyIncidentReport, verifyVerdict } from "kyp-protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkPayment, type EvaluatorConfig } from "../src/check.ts";
import { fileIncidents, label, memoryIncidents, resume, type IncidentStore } from "../src/incidents.ts";
import { parsePolicy } from "../src/policy.ts";
import { incidentExport, ReportError, type ReportSigner } from "../src/report.ts";
import { memoryReviews } from "../src/reviews.ts";
import { memorySpending } from "../src/spending.ts";

const USDC = "stellar:testnet/sep41:CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const PAYER = "stellar:testnet:CBKNBZEI5VNJAJNARNRXI7RX6GKBGSF7NWLZTXBKAGDYAHCC27PH7OSL";
const OTHER_PAYER = "stellar:testnet:CCGX3BPS4KODMCTQM7LU2PHHUI4RWVTRRIETFQFGOKU6IWNMP67YZUKX";
const STORE = "stellar:testnet:GDQ6OAYCKEAFLFKGWI45PC4Q6HPNFCZBZLIZYTELC3BHQ3WSB6RQEMJT";
const STRANGER = "stellar:testnet:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const rail = { protocol: "x402", network: "stellar:testnet" };
const policyOf = (posture: unknown = { watchAfter: 2, stopAfter: 4, windowMinutes: 60 }): string =>
  JSON.stringify({ payers: [PAYER, OTHER_PAYER], rails: [rail], assets: [{ asset: USDC, decimals: 7, cap: "50000000" }], payees: [STORE], ...(posture !== null && { posture }) });

let config: EvaluatorConfig;
let incidents: IncidentStore;
let signer: ReportSigner;
let clock: Date;
const later = (minutes: number): void => {
  clock = new Date(clock.getTime() + minutes * 60_000);
};
/** One incident that counts: a payment to an account that is not on the list. */
const stray = (payer = PAYER) => checkPayment({ payer, payee: STRANGER, amount: { value: "10000000", asset: USDC, decimals: 7 }, rail }, config);
const report = (payer = PAYER) => incidentExport(incidents, config.policyText, payer, signer, clock);
const verify = async (payer = PAYER, options: Record<string, unknown> = {}) => verifyIncidentReport(JSON.parse(JSON.stringify(await report(payer))), { trustedKeys: [signer.key], now: clock, ...options });

beforeEach(async () => {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const policyText = policyOf();
  incidents = memoryIncidents();
  clock = new Date("2026-12-26T12:00:00Z");
  signer = { seed, key: await publicKeyFromSeed(seed), id: "https://evaluator.test" };
  config = { policy: parsePolicy(policyText), policyText, ...signer, reviews: memoryReviews(), incidents, spending: memorySpending(), now: () => clock, log: () => undefined };
});

describe("signed incident report", () => {
  it("a payer with nothing against it gets an empty report that verifies", async () => {
    const result = await verify();
    expect(result).toMatchObject({ ok: true, report: { body: { payer: PAYER, posture: { state: "normal", count: 0 }, incidents: [], evaluator: { id: "https://evaluator.test", key: signer.key } } } });
  });

  it("lists what the evaluator stopped, oldest first, with the verdict each one got", async () => {
    const first = await stray();
    later(5);
    const second = await stray();
    const { body } = await report();
    expect(body.incidents.map((i) => i.code)).toEqual(["PAYEE_NOT_ALLOWED", "PAYEE_NOT_ALLOWED"]);
    expect(body.incidents.map((i) => i.verdict)).toEqual([first.hash, second.hash]);
    expect(body.incidents[0]).toMatchObject({ kind: "stopped", counts: true, payee: STRANGER, asset: USDC, amount: "10000000" });
    expect(Date.parse(body.incidents[0]!.at)).toBeLessThan(Date.parse(body.incidents[1]!.at));
  });

  it("carries no free text and no review reference", async () => {
    await stray();
    const { body } = await report();
    expect(Object.keys(body.incidents[0]!).sort()).toEqual(["amount", "asset", "at", "code", "counts", "id", "kind", "payee", "verdict"]);
    expect(JSON.stringify(body)).not.toContain("evidence");
  });

  it("says under watch when the evaluator is watching, and the report verifies", async () => {
    await stray();
    await stray();
    expect(await verify()).toMatchObject({ ok: true, report: { body: { posture: { state: "watch", count: 2 }, rule: { watchAfter: 2, stopAfter: 4, windowMinutes: 60 } } } });
  });

  it("says stopped, with the moment, when the evaluator stopped the payer", async () => {
    for (let i = 0; i < 4; i++) {
      await stray();
      later(1);
    }
    const result = await verify();
    expect(result).toMatchObject({ ok: true, report: { body: { posture: { state: "stopped" } } } });
    if (result.ok) expect(result.report.body.posture.stoppedAt).toBe(result.report.body.incidents[3]!.at);
  });

  it("a dismissed incident stays in the report and stops counting", async () => {
    await stray();
    await stray();
    label(incidents, incidents.list()[0]!.id, "dismissed", clock);
    const { body } = await report();
    expect(body.posture).toEqual({ state: "normal", count: 1 });
    expect(body.incidents.map((i) => [i.label, i.counts])).toEqual([["dismissed", false], [undefined, true]]);
    expect((await verify()).ok).toBe(true);
  });

  it("after the owner resumes the payer, earlier incidents are listed and no longer count", async () => {
    for (let i = 0; i < 4; i++) await stray();
    later(1);
    resume(incidents, PAYER, clock);
    later(1);
    const { body } = await report();
    expect(body.posture).toEqual({ state: "normal", count: 0 });
    expect(body.incidents).toHaveLength(4);
    expect(body.incidents.every((i) => !i.counts)).toBe(true);
    expect((await verify()).ok).toBe(true);
  });

  it("the watch lifts with time and the report follows", async () => {
    await stray();
    await stray();
    later(61);
    expect(await verify()).toMatchObject({ ok: true, report: { body: { posture: { state: "normal", count: 0 } } } });
  });

  it("without a rule nothing counts and the posture is normal", async () => {
    config.policyText = policyOf(null);
    config.policy = parsePolicy(config.policyText);
    await stray();
    const { body } = await report();
    expect(body).not.toHaveProperty("rule");
    expect(body.posture).toEqual({ state: "normal", count: 0 });
    expect(body.incidents[0]!.counts).toBe(false);
    expect((await verify()).ok).toBe(true);
  });

  it("is about one payer only", async () => {
    await stray();
    await stray(OTHER_PAYER);
    await stray(OTHER_PAYER);
    expect((await report()).body.incidents).toHaveLength(1);
    expect((await report(OTHER_PAYER)).body).toMatchObject({ payer: OTHER_PAYER, posture: { state: "watch", count: 2 } });
  });

  it("refuses a payer the policy does not name", async () => {
    await expect(report(STRANGER)).rejects.toBeInstanceOf(ReportError);
    await expect(report(STRANGER)).rejects.toMatchObject({ code: "PAYER_NOT_SERVED" });
  });

  it("a relying party can ask for this payer and for a fresh report", async () => {
    await stray();
    expect((await verify(PAYER, { payer: PAYER, maxAgeSeconds: 60 })).ok).toBe(true);
    expect(await verify(PAYER, { payer: OTHER_PAYER })).toMatchObject({ ok: false, error: { code: "KYP_PAYMENT_MISMATCH" } });
    const old = JSON.parse(JSON.stringify(await report())) as unknown;
    later(10);
    expect(await verifyIncidentReport(old, { trustedKeys: [signer.key], now: clock, maxAgeSeconds: 60 })).toMatchObject({ ok: false, error: { code: "KYP_EXPIRED" } });
  });

  it("does not verify under another evaluator's key", async () => {
    const other = await publicKeyFromSeed(crypto.getRandomValues(new Uint8Array(32)));
    expect(await verify(PAYER, { trustedKeys: [other] })).toMatchObject({ ok: false, error: { code: "KYP_UNTRUSTED_EVALUATOR" } });
  });

  it("an owner cannot quietly drop an incident from a signed report", async () => {
    await stray();
    await stray();
    const signed = JSON.parse(JSON.stringify(await report())) as { body: { incidents: unknown[]; posture: { state: string; count: number } } };
    signed.body.incidents.pop();
    signed.body.posture = { state: "normal", count: 1 };
    expect(await verifyIncidentReport(signed, { trustedKeys: [signer.key], now: clock })).toMatchObject({ ok: false, error: { code: "KYP_HASH_MISMATCH" } });
  });

  it("the report's signature does not pass as a verdict, nor a verdict's as a report", async () => {
    const verdict = await stray();
    const signed = await report();
    const payment = { payer: PAYER, payee: STRANGER, amount: { value: "10000000", asset: USDC, decimals: 7 }, rail };
    expect((await verifyVerdict({ ...verdict, signature: signed.signature }, { trustedKeys: [signer.key], payment, now: clock })).ok).toBe(false);
    expect(await verifyIncidentReport({ ...signed, signature: verdict.signature }, { trustedKeys: [signer.key], now: clock })).toMatchObject({ ok: false, error: { code: "KYP_BAD_SIGNATURE" } });
  });
});

// Each test starts the real command in a process of its own, which takes seconds on a slow disk.
describe("kyp-evaluator export", { timeout: 60_000 }, () => {
  let dir: string;
  const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
  const run = (args: string[], env: Record<string, string> = {}): { code: number; out: string; err: string } => {
    try {
      const out = execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", main, ...args], { env: { ...process.env, KYP_EVALUATOR_SEED_FILE: join(dir, "evaluator.seed"), KYP_POLICY_FILE: join(dir, "policy.json"), KYP_INCIDENTS_FILE: join(dir, "incidents.json"), ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      return { code: 0, out, err: "" };
    } catch (error) {
      const e = error as { status: number; stdout: string; stderr: string };
      return { code: e.status, out: e.stdout, err: e.stderr };
    }
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kyp-report-"));
    writeFileSync(join(dir, "evaluator.seed"), `${Buffer.from(signer.seed).toString("base64")}\n`);
    writeFileSync(join(dir, "policy.json"), policyOf());
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("prints a report that verifies under the evaluator's public key", async () => {
    config.incidents = fileIncidents(join(dir, "incidents.json"));
    clock = new Date(Date.now() - 60_000);
    await stray();
    await stray();
    const { code, out } = run(["export", PAYER], { KYP_EVALUATOR_ID: "https://evaluator.test" });
    expect(code).toBe(0);
    const result = await verifyIncidentReport(JSON.parse(out), { trustedKeys: [signer.key], payer: PAYER, maxAgeSeconds: 120 });
    expect(result).toMatchObject({ ok: true, report: { body: { posture: { state: "watch", count: 2 }, evaluator: { id: "https://evaluator.test" } } } });
    expect(out).not.toContain(Buffer.from(signer.seed).toString("base64"));
  });

  it.each([
    ["no payer", ["export"], {}, "USAGE"],
    ["a payer the policy does not name", ["export", STRANGER], {}, "PAYER_NOT_SERVED"],
    ["no incidents file", ["export", PAYER], { KYP_INCIDENTS_FILE: "" }, "CONFIG_MISSING"],
    ["no seed file", ["export", PAYER], { KYP_EVALUATOR_SEED_FILE: "" }, "CONFIG_MISSING"],
    ["a seed file that is not there", ["export", PAYER], { KYP_EVALUATOR_SEED_FILE: "nowhere.seed" }, "CONFIG_UNREADABLE"],
  ])("fails with a typed error on %s", (_name, args, env, expected) => {
    const { code, out, err } = run(args, env);
    expect(code).not.toBe(0);
    expect(`${out}${err}`).toContain(`"code":"${expected}"`);
  });

  it("fails on a seed that is not 32 bytes", () => {
    writeFileSync(join(dir, "evaluator.seed"), "c2hvcnQ=\n");
    const { code, out, err } = run(["export", PAYER]);
    expect(code).not.toBe(0);
    expect(`${out}${err}`).toContain('"code":"SEED_INVALID"');
  });
});
