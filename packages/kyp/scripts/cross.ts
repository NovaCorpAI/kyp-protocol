/**
 * Differential test: random verdicts, verified by the reference verifier of this
 * package and by another implementation, which must give the same answer every time.
 *
 *   node scripts/cross.ts --cmd "python ../../implementations/python/kyp_verify.py --lines"
 *   node scripts/cross.ts --cmd "..." --seed 12345 --count 2000
 *
 * The conformance vectors say what the right answer is for 35 chosen cases. This
 * asks a different question: on inputs nobody chose, do two implementations
 * written apart ever disagree? Each case starts from a vector, changes the
 * verdict or its context at random, and sometimes signs the result again with a
 * test key, so that the checks behind the signature are reached too.
 *
 * The command is started once. It reads one JSON request per line on stdin and
 * writes one JSON answer per line on stdout, in the same order, with the
 * requests and answers of `conformance.ts`.
 *
 * The seed is printed: the same seed and count rebuild the same cases.
 * Exit code 0 when every answer agrees, 1 otherwise.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hashBody, sha256Hex } from "../src/index.ts";
import { signHash } from "../src/crypto.ts";
import { INCIDENT_VECTORS_PATH, reference, VECTORS_PATH, type ConformanceRequest, type ReportContext, type VerifyContext } from "./conformance.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Obj = { [key: string]: Json };

/** mulberry32: small, seeded, and the same on every machine. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hexToBytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));
const isObj = (x: Json | undefined): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const clone = <T>(x: T): T => structuredClone(x);

const STRINGS = [
  "", " ", "x", "allow", "hold", "block", "pass", "fail", "ed25519", "kyp-verdict-0", "kyp-verdict-1", "0", "1", "01", "-1", "1.0",
  " 1", "1e3", "12500000", "99999999999999999999999999", "é", "\u00e9", "e\u0301", "\u2028", "\ud83d\ude00", "\u0000", "\"", "\\", "\n",
  "2026-12-10T15:05:00Z", "2026-12-10T15:05:00.000Z", "2026-12-10T15:05:00+00:00", "2026-12-10 15:05:00Z", "2026-12-10T15:05:00",
  "2026-13-10T15:05:00Z", "2026-12-10T24:00:00Z", "2026-12-10T15:05:60Z", "9999-12-31T23:59:59Z", "0001-01-01T00:00:00Z",
  "stellar:pubnet:GPAYEEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "stellar:testnet:GPAYEEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAA", "AAAAAAAAAAAAAAAAAAAAA", "AAAAAAAAAAAAAAAAAAAAA=", "a".repeat(64), "A".repeat(64), "a".repeat(63),
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "not base64!",
  // Edges found when a third verifier was written from the document alone (implementations/rust/NOTES.md).
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB=", "\ud800", "x\udc00y", "0000-01-01T00:00:00Z", "2026-12-10T15:05:00.000000001Z",
  "2026-12-10T15:00:00.000000001Z", "2026-12-10T15:10:00.999999999Z", "2026-02-29T15:05:00Z", "012500000", "kyp-incidents-0",
];
const NUMBERS = [0, -0, 1, -1, 2, 3, 7, 0.5, 1.5, 1e21, 1e-7, 123456789012345680000, 9007199254740991, -9007199254740991, 4.35, 0.1 + 0.2, 1e300, 5e-324];

function scalar(rand: () => number): Json {
  const r = rand();
  if (r < 0.08) return null;
  if (r < 0.16) return rand() < 0.5;
  if (r < 0.4) return NUMBERS[Math.floor(rand() * NUMBERS.length)]!;
  if (r < 0.9) return STRINGS[Math.floor(rand() * STRINGS.length)]!;
  return rand() < 0.5 ? [] : {};
}

const INTEGERS = [0, 1, -1, 2, 7, 18, 255, 4294967296, 9007199254740991, -9007199254740991];

/** What a KYP document may contain (spec 4.4): strings, booleans and safe integers. */
function documentScalar(rand: () => number): Json {
  const r = rand();
  if (r < 0.15) return rand() < 0.5;
  if (r < 0.4) return INTEGERS[Math.floor(rand() * INTEGERS.length)]!;
  if (r < 0.9) return STRINGS[Math.floor(rand() * STRINGS.length)]!;
  return rand() < 0.5 ? [] : {};
}

/**
 * Any value a KYP document may contain, a few levels deep: what two canonicalizers have to
 * agree on. A `null` or a number that is not a safe integer is left out on purpose: no valid
 * body has one, and the spec does not say what a canonicalizer does with it.
 */
export function anyJson(rand: () => number, depth = 0): Json {
  const r = rand();
  if (depth > 3 || r < 0.5) return documentScalar(rand);
  const size = Math.floor(rand() * 5);
  if (r < 0.75) return Array.from({ length: size }, () => anyJson(rand, depth + 1));
  const out: Obj = {};
  for (let i = 0; i < size; i++) out[STRINGS[Math.floor(rand() * STRINGS.length)]! + (rand() < 0.5 ? "" : String(i))] = anyJson(rand, depth + 1);
  return out;
}

/** Every place in a value where something can be changed: the path to each member and element. */
function paths(value: Json, at: (string | number)[] = [], out: (string | number)[][] = []): (string | number)[][] {
  if (Array.isArray(value)) value.forEach((v, i) => (out.push([...at, i]), paths(v, [...at, i], out)));
  else if (isObj(value)) for (const k of Object.keys(value)) (out.push([...at, k]), paths(value[k]!, [...at, k], out));
  return out;
}

function parentOf(root: Json, path: (string | number)[]): { parent: Json[] | Obj; key: string | number } | undefined {
  let node: Json = root;
  for (const step of path.slice(0, -1)) {
    if (Array.isArray(node)) node = node[step as number]!;
    else if (isObj(node)) node = node[step as string]!;
    else return undefined;
  }
  if (!Array.isArray(node) && !isObj(node)) return undefined;
  return { parent: node, key: path[path.length - 1]! };
}

const shiftTime = (text: string, seconds: number): string => {
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? text : new Date(ms + seconds * 1000).toISOString().replace(".000Z", "Z");
};
const SHIFTS = [-86400, -3600, -601, -600, -599, -61, -60, -59, -1, 1, 59, 60, 61, 299, 300, 301, 599, 600, 601, 3600, 86400];

/** One random change somewhere inside `root`. Returns what it did, for the report. */
function mutate(root: Json, rand: () => number): string {
  const all = paths(root);
  if (all.length === 0) return "nothing";
  const path = all[Math.floor(rand() * all.length)]!;
  const spot = parentOf(root, path);
  if (!spot) return "nothing";
  const { parent, key } = spot;
  const current = Array.isArray(parent) ? parent[key as number]! : parent[key as string]!;
  const where = path.join(".");
  const set = (v: Json): void => void (Array.isArray(parent) ? (parent[key as number] = v) : (parent[key as string] = v));
  const r = rand();
  if (r < 0.15) {
    if (Array.isArray(parent)) parent.splice(key as number, 1);
    else delete parent[key as string];
    return `drop ${where}`;
  }
  if (r < 0.4) return set(scalar(rand)), `replace ${where}`;
  if (r < 0.5 && isObj(current)) return (current[rand() < 0.5 ? "extra" : "note"] = scalar(rand)), `add a member to ${where}`;
  if (r < 0.58 && Array.isArray(current)) return current.push(current.length > 0 && rand() < 0.5 ? clone(current[0]!) : scalar(rand)), `add an element to ${where}`;
  if (typeof current === "string") {
    if (!Number.isNaN(Date.parse(current)) && /^\d{4}-/.test(current)) {
      return set(shiftTime(current, SHIFTS[Math.floor(rand() * SHIFTS.length)]!)), `shift ${where}`;
    }
    if (/^(0|[1-9]\d*)$/.test(current) && rand() < 0.7) {
      const n = BigInt(current) + BigInt([-1, 1, 10, 1000000][Math.floor(rand() * 4)]!);
      return set(String(n < 0n ? 0n : n)), `change the number in ${where}`;
    }
    if (current.length > 0 && rand() < 0.6) {
      const i = Math.floor(rand() * current.length);
      const c = current[i] === "A" ? "B" : "A";
      return set(current.slice(0, i) + c + current.slice(i + 1)), `change one character of ${where}`;
    }
    return set(rand() < 0.5 ? current.toUpperCase() : current + " "), `reshape ${where}`;
  }
  if (typeof current === "number") return set(current + [-1, 1, 0.5][Math.floor(rand() * 3)]!), `change ${where}`;
  return set(scalar(rand)), `replace ${where}`;
}

const ACCOUNTS = [
  "stellar:pubnet:CPAYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "stellar:pubnet:GPAYEEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "stellar:pubnet:CESCROWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "stellar:testnet:GPAYEEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "stellar:pubnet:gpayeeaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
];
const pick = <T>(rand: () => number, from: readonly T[]): T => from[Math.floor(rand() * from.length)]!;

/**
 * One change to what the relying party says it is about to pay. The context stays well formed:
 * it is the caller's own input, and what a verifier does with a caller's mistake is its own
 * interface, not the protocol.
 */
function mutateContext(context: Obj, rand: () => number): string {
  const payment = context.payment as Obj;
  const amount = payment.amount as Obj;
  const rail = payment.rail as Obj;
  const r = rand();
  if (r < 0.22) return (context.now = shiftTime(String(context.now), pick(rand, SHIFTS))), "now shifted";
  if (r < 0.32) return (payment.payer = pick(rand, ACCOUNTS)), "another payer";
  if (r < 0.44) return (payment.payee = pick(rand, ACCOUNTS)), "another payee";
  if (r < 0.56) {
    // A presented amount that is not written as in 4.7 matches nothing (section 6): both sides must say so.
    if (typeof amount.value !== "string" || !/^[0-9]+$/.test(amount.value) || rand() < 0.2) {
      return (amount.value = pick<Json>(rand, ["012500000", "1.5", "", "-1", " 1", "1e3", 12500000, 0, true])), "an amount badly written";
    }
    const n = BigInt(amount.value) + BigInt(pick(rand, [-1, 1, 10, 1000000]));
    return (amount.value = String(n < 0n ? 0n : n)), "another amount";
  }
  if (r < 0.62) return (amount.decimals = pick(rand, [0, 2, 6, 7, 18])), "other decimals";
  if (r < 0.68) return (amount.asset = pick(rand, [String(amount.asset).toLowerCase(), "stellar:pubnet/native", "stellar:testnet/sep41:CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75"])), "another asset";
  if (r < 0.74) return (rail.protocol = pick(rand, ["x402", "mpp", "X402", "ap2"])), "another protocol";
  if (r < 0.8) return (rail.network = pick(rand, ["stellar:pubnet", "stellar:testnet", "eip155:8453"])), "another network";
  if (r < 0.88) {
    if (typeof context.offer === "string" && rand() < 0.5) return (context.offer = context.offer + " "), "offer changed";
    if (typeof context.offer === "string") return delete context.offer, "offer withdrawn";
    return (context.offer = '{"x402Version":2,"accepts":[{"scheme":"exact","amount":"12500000"}]}'), "offer presented";
  }
  const keys = context.trustedKeys as Json[];
  if (rand() < 0.5 && keys.length > 0) return keys.splice(Math.floor(rand() * keys.length), 1), "a trusted key removed";
  return keys.push(pick(rand, ["vtXDWnzC0d56GFbmbU93yo6DKGImRNPyASYtj7LNJUE=", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "not base64!"])), "a trusted key added";
}

export interface CrossCase {
  from: string;
  changes: string[];
  request: ConformanceRequest;
}

/** Builds `count` requests from the vectors and a seed. Same seed, same requests. */
export async function buildCases(seed: number, count: number, path: string = VECTORS_PATH): Promise<CrossCase[]> {
  const rand = prng(seed);
  const vectors = JSON.parse(readFileSync(path, "utf8")) as { cases: { name: string; verdict: Json; context: VerifyContext }[] };
  const seeds = [hexToBytes(await sha256Hex("kyp-verdict-0 test evaluator 1")), hexToBytes(await sha256Hex("kyp-verdict-0 test evaluator 2"))];
  const reports = JSON.parse(readFileSync(INCIDENT_VECTORS_PATH, "utf8")) as { cases: { name: string; report: Json; context: ReportContext }[] };
  const cases: CrossCase[] = [];
  for (let n = 0; n < count; n++) {
    // One case in five is an incident report (spec 8.1), changed and signed again the same way.
    if (rand() < 0.2) {
      const origin = reports.cases[Math.floor(rand() * reports.cases.length)]!;
      let report = clone(origin.report);
      const context = clone(origin.context) as unknown as Obj;
      const changes: string[] = [];
      const body = isObj(report) ? report.body : undefined;
      const bodyChanges = body === undefined ? 0 : Math.floor(rand() * 3);
      for (let i = 0; i < bodyChanges; i++) changes.push(`body: ${mutate(body!, rand)}`);
      if (isObj(report) && body !== undefined && rand() < 0.8) {
        try {
          const hash = await hashBody(body);
          report.hash = hash;
          changes.push("hash recomputed");
          if (rand() < 0.85) {
            const which = rand() < 0.85 ? 0 : 1;
            // Now and then under the verdict's prefix: it must not verify as a report.
            const tag = rand() < 0.9 ? "kyp-incidents-0" : "kyp-verdict-0";
            report.signature = await signHash(hash, seeds[which]!, tag);
            changes.push(`signed again with test key ${which + 1} as ${tag}`);
          }
        } catch {
          changes.push("body cannot be hashed");
        }
      }
      if (rand() < 0.12) changes.push(`envelope: ${mutate(report, rand)}`);
      if (rand() < 0.03) (report = scalar(rand)), changes.push("report replaced");
      if (rand() < 0.45) {
        const r = rand();
        const keys = context.trustedKeys as Json[];
        if (r < 0.35) (context.now = shiftTime(String(context.now), pick(rand, SHIFTS))), changes.push("context: now shifted");
        else if (r < 0.55) (context.payer = pick(rand, ACCOUNTS)), changes.push("context: a payer named");
        else if (r < 0.8) (context.maxAgeSeconds = pick(rand, [0, 1, 59, 60, 61, 299, 300, 301, 3600, 86400])), changes.push("context: a maximum age set");
        else if (rand() < 0.5 && keys.length > 0) keys.splice(Math.floor(rand() * keys.length), 1), changes.push("context: a trusted key removed");
        else keys.push(pick(rand, ["mZH9xkfjvKMInrn0uDZ9wJPBBdi1RQTqh8yKl1d4um8=", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "not base64!"])), changes.push("context: a trusted key added");
      }
      cases.push({ from: origin.name, changes, request: { kind: "verify-report", report, context: context as unknown as ReportContext } });
      continue;
    }
    if (rand() < 0.15) {
      cases.push({ from: "canonicalization", changes: [], request: { kind: "canonicalize", input: anyJson(rand) } });
      continue;
    }
    const origin = vectors.cases[Math.floor(rand() * vectors.cases.length)]!;
    let verdict = clone(origin.verdict);
    const context = clone(origin.context) as unknown as Obj;
    const changes: string[] = [];
    const body = isObj(verdict) ? verdict.body : undefined;

    const bodyChanges = body === undefined ? 0 : Math.floor(rand() * 3);
    for (let i = 0; i < bodyChanges; i++) changes.push(`body: ${mutate(body!, rand)}`);
    // After changing the body, sometimes repair the hash, and sometimes the signature too,
    // as an issuer of that body would: otherwise every case stops at the hash.
    if (isObj(verdict) && body !== undefined && rand() < 0.75) {
      try {
        const hash = await hashBody(body);
        verdict.hash = hash;
        changes.push("hash recomputed");
        if (rand() < 0.8) {
          const which = rand() < 0.85 ? 0 : 1;
          verdict.signature = await signHash(hash, seeds[which]!);
          changes.push(`signed again with test key ${which + 1}`);
        }
      } catch {
        changes.push("body cannot be hashed");
      }
    }
    if (rand() < 0.12) changes.push(`envelope: ${mutate(verdict, rand)}`);
    if (rand() < 0.03) (verdict = scalar(rand)), changes.push("verdict replaced");

    const contextChanges = rand() < 0.45 ? 1 + Math.floor(rand() * 2) : 0;
    for (let i = 0; i < contextChanges; i++) changes.push(`context: ${mutateContext(context, rand)}`);
    if (rand() < 0.1 && isObj(verdict) && isObj(verdict.body) && typeof verdict.body.id === "string") {
      context.settledIds = [verdict.body.id];
      changes.push("context: the verdict has settled");
    }
    if (rand() < 0.1) (context.minLevel = Math.floor(rand() * 3)), changes.push("context: minLevel set");
    cases.push({ from: origin.name, changes, request: { kind: "verify", verdict, context: context as unknown as VerifyContext } });
  }
  return cases;
}

/** Sends every request to a command started once: one request per line in, one answer per line out. */
export function askLines(line: string, requests: ConformanceRequest[]): unknown[] {
  const run = spawnSync(line, {
    shell: true,
    input: requests.map((r) => JSON.stringify(r)).join("\n") + "\n",
    encoding: "utf8",
    timeout: 300_000,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (run.error) throw new Error(`the command did not run: ${run.error.message}`);
  if (run.status !== 0) throw new Error(`the command exited with ${run.status}: ${run.stderr.trim().slice(0, 300)}`);
  const lines = run.stdout.split("\n").filter((l) => l.trim() !== "");
  if (lines.length !== requests.length) throw new Error(`${requests.length} requests, ${lines.length} answers`);
  return lines.map((l) => {
    try {
      return JSON.parse(l) as unknown;
    } catch {
      return { error: `not JSON: ${l.slice(0, 120)}` };
    }
  });
}

/** What two answers have to agree on. */
const essence = (answer: unknown): string => {
  const a = (answer ?? {}) as Record<string, unknown>;
  if ("canonical" in a || "sha256" in a) return JSON.stringify({ canonical: a.canonical, sha256: a.sha256 });
  if (a.ok === true) return JSON.stringify({ ok: true, decision: a.decision, destination: a.destination });
  if (a.ok === false) return JSON.stringify({ ok: false, code: a.code });
  return JSON.stringify(a);
};

export interface CrossReport {
  total: number;
  disagreements: { index: number; from: string; changes: string[]; reference: string; other: string; request: ConformanceRequest }[];
  /** How many cases ended in each answer: shows the cases did not all stop at the same check. */
  spread: Record<string, number>;
}

export async function cross(line: string, seed: number, count: number): Promise<CrossReport> {
  const cases = await buildCases(seed, count);
  const others = askLines(line, cases.map((c) => c.request));
  const report: CrossReport = { total: cases.length, disagreements: [], spread: {} };
  for (const [index, c] of cases.entries()) {
    let mine: unknown;
    try {
      mine = await reference(c.request);
    } catch (error) {
      mine = { threw: String(error instanceof Error ? error.message : error) };
    }
    const a = essence(mine);
    const b = essence(others[index]);
    const m = mine as Record<string, unknown>;
    const kind = c.request.kind === "verify-report" ? "report " : "";
    const label = c.request.kind === "canonicalize" ? "canonicalized" : m.ok === true ? `${kind}ok${m.decision === undefined ? "" : ` ${String(m.decision)}`}` : `${kind}${String(m.code ?? "threw")}`;
    report.spread[label] = (report.spread[label] ?? 0) + 1;
    if (a !== b) report.disagreements.push({ index, from: c.from, changes: c.changes, reference: a, other: b, request: c.request });
  }
  return report;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const value = (flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const line = value("--cmd");
  const seed = value("--seed") === undefined ? (Date.now() ^ (process.pid << 16)) >>> 0 : Number(value("--seed"));
  const count = Number(value("--count") ?? "1000");
  if (!line || !Number.isInteger(seed) || seed < 0 || !Number.isInteger(count) || count <= 0) {
    console.error(JSON.stringify({ code: "USAGE", message: "--cmd is required; --seed and --count are whole numbers", hint: 'node scripts/cross.ts --cmd "python verify.py --lines" --seed 1 --count 1000' }));
    process.exit(2);
  }
  const report = await cross(line, seed, count);
  for (const d of report.disagreements.slice(0, 20)) {
    console.log(`DISAGREE  case ${d.index}, from ${d.from}`);
    console.log(`      changes    ${d.changes.join("; ") || "none"}`);
    console.log(`      reference  ${d.reference}`);
    console.log(`      other      ${d.other}`);
    console.log(`      request    ${JSON.stringify(d.request).slice(0, 2000)}`);
  }
  console.log("\nanswers of the reference verifier:");
  for (const [label, n] of Object.entries(report.spread).sort((x, y) => y[1] - x[1])) console.log(`  ${String(n).padStart(6)}  ${label}`);
  const bad = report.disagreements.length;
  console.log(`\n${report.total - bad} of ${report.total} random cases agree (seed ${seed}, ${line})`);
  process.exit(bad === 0 ? 0 : 1);
}
