/**
 * The connector between a KYP evaluator and SafePay Check.
 *
 * SafePay (https://safepay.agentposhq.com, MIT, by the same team as KYP) judges a planned
 * payment: its own rules, a live web check of the merchant and a review of whether the payment
 * serves the task. It answers allow, hold or block with a signed attestation, and moves no
 * money. This file asks it, verifies what came back, and turns it into KYP checks.
 *
 * Nothing here trusts the network: the attestation must be signed by the key the owner
 * pinned, and must name the same payee, amount and verdict that were asked. Anything else is
 * an error, and the evaluator turns every error into a block.
 */
import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import type { Check } from "kyp-protocol";

export const SAFEPAY_PRECHECK = "safepay-precheck-1";
/** The reverse DNS check type under which SafePay's overall answer travels (spec 4.4). */
export const SAFEPAY_CHECK = "com.agentposhq.safepay";

export type SafePayErrorCode =
  | "AMOUNT_NOT_REPRESENTABLE"
  | "SAFEPAY_UNREACHABLE"
  | "SAFEPAY_REFUSED"
  | "SAFEPAY_MALFORMED"
  | "SAFEPAY_ATTESTATION_INVALID"
  | "SAFEPAY_ATTESTATION_MISMATCH";

export class SafePayError extends Error {
  readonly code: SafePayErrorCode;
  readonly hint: string;
  constructor(code: SafePayErrorCode, message: string, hint: string) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}

/** A JSON number kept as the text it was written with: `0.0` and `0` hash differently. */
class NumberToken {
  readonly source: string;
  constructor(source: string) {
    this.source = source;
  }
}

/** A number written exactly as `source`, for a document that must hash as SafePay hashes it. */
export const numberToken = (source: string): unknown => new NumberToken(source);

/** JSON.parse that keeps the source text of every number (needs Node 22 or later). */
export function parseKeepingNumbers(text: string): unknown {
  const reviver = (_key: string, value: unknown, context?: { source?: string }): unknown =>
    typeof value === "number" && context?.source !== undefined ? new NumberToken(context.source) : value;
  return JSON.parse(text, reviver as (key: string, value: unknown) => unknown);
}

/** SafePay's canonical form: Python's `json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False)`. */
export function safepayCanonical(value: unknown): string {
  if (value instanceof NumberToken) return value.source;
  if (value === null || typeof value === "boolean" || typeof value === "number") return JSON.stringify(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(safepayCanonical).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${safepayCanonical(v)}`).join(",")}}`;
  }
  throw new SafePayError("SAFEPAY_MALFORMED", "the attestation holds a value JSON cannot carry", "ask SafePay again");
}

const plain = (value: unknown): unknown =>
  value instanceof NumberToken
    ? Number(value.source)
    : Array.isArray(value)
      ? value.map(plain)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]))
        : value;

/**
 * An amount in the asset's smallest unit, as whole cents. SafePay works in cents: an amount
 * with a fraction of a cent cannot be asked about exactly, and is refused rather than rounded.
 */
export function toCents(value: string, decimals: number): bigint {
  if (!/^(0|[1-9][0-9]*)$/.test(value) || !Number.isInteger(decimals) || decimals < 0) {
    throw new SafePayError("AMOUNT_NOT_REPRESENTABLE", "the amount is not an integer in minor units", "pass the amount as KYP does: a decimal string and the asset's decimals");
  }
  const units = BigInt(value);
  const cents = decimals >= 2 ? units / 10n ** BigInt(decimals - 2) : units * 10n ** BigInt(2 - decimals);
  const exact = decimals >= 2 ? units % 10n ** BigInt(decimals - 2) === 0n : true;
  if (!exact || cents <= 0n || cents > 900_000_000_000n) {
    throw new SafePayError("AMOUNT_NOT_REPRESENTABLE", "SafePay judges whole cents, and this amount is not a positive number of them", "ask about an amount with at most two decimals");
  }
  return cents;
}

export interface SafePayQuestion {
  /** The payee as SafePay sees it: a wallet address for a stablecoin. */
  payee: string;
  /** Whole cents (see `toCents`). */
  cents: bigint;
  /** `USDC`, `PYUSD` or an ISO 4217 code. */
  currency: string;
  /** For a stablecoin: `stellar`, `base`... */
  network?: string;
  merchantName: string;
  merchantUrl?: string;
  /** What the owner asked the agent to do. */
  task: string;
}

export interface SafePayAnswer {
  verdict: "allow" | "hold" | "block";
  checkId: string;
  reasons: string[];
  /** SafePay's own checks, by name: true when every check of that name passed. */
  passed: Record<string, boolean>;
  validUntil: string;
}

export interface SafePayOptions {
  /** The MCP endpoint, for example https://safepay.agentposhq.com/mcp. */
  url: string;
  /** The agent key SafePay issued to this account (`spk_...`). Never logged. */
  agentKey: string;
  /** SafePay's Ed25519 public key, base64url, as its keys document publishes it (`x`). Pinned by the owner. */
  trustedKey: string;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
  timeoutMs?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** Asks SafePay about one payment and returns its answer only if the signed attestation backs it. */
export async function askSafePay(question: SafePayQuestion, options: SafePayOptions): Promise<SafePayAnswer> {
  const amount = Number(question.cents) / 100; // SafePay's interface takes a number; the attestation's amountMinor is checked below, exactly.
  const body = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "safepay_check_payment",
      arguments: {
        merchant_name: question.merchantName,
        ...(question.merchantUrl !== undefined && { merchant_url: question.merchantUrl }),
        amount,
        currency: question.currency,
        ...(question.network !== undefined && { network: question.network }),
        payee: question.payee,
        task: question.task,
      },
    },
  };
  let text: string;
  try {
    const response = await (options.fetch ?? globalThis.fetch)(options.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${options.agentKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
    if (!response.ok) throw new SafePayError("SAFEPAY_REFUSED", `SafePay answered ${response.status}`, response.status === 401 ? "check the agent key" : "try again later");
    text = await response.text();
  } catch (error) {
    if (error instanceof SafePayError) throw error;
    throw new SafePayError("SAFEPAY_UNREACHABLE", "SafePay did not answer", "check the address and the network; the payment stays blocked meanwhile");
  }

  let result: Record<string, unknown>;
  try {
    // Streamable HTTP may answer as one server-sent event.
    const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "").slice(5);
    const envelope = JSON.parse(json) as { result?: { isError?: boolean; content?: { type: string; text?: string }[] }; error?: { message?: string } };
    const inner = envelope.result?.content?.find((c) => c.type === "text")?.text;
    if (envelope.error || envelope.result?.isError || inner === undefined) throw new SafePayError("SAFEPAY_REFUSED", "SafePay refused the question", "check the agent key and the fields sent");
    const parsed = parseKeepingNumbers(inner);
    if (!isRecord(parsed)) throw new Error("not an object");
    result = parsed;
  } catch (error) {
    if (error instanceof SafePayError) throw error;
    throw new SafePayError("SAFEPAY_MALFORMED", "SafePay's answer is not the JSON it documents", "ask again; if it repeats, the service changed its format");
  }

  const attestation = result.attestation;
  if (!isRecord(attestation) || !isRecord(attestation.body) || typeof attestation.hash !== "string" || typeof attestation.signature !== "string") {
    throw new SafePayError("SAFEPAY_ATTESTATION_INVALID", "SafePay's answer carries no signed attestation", "an unsigned answer is worth nothing: the payment stays blocked");
  }
  const signed = attestation.body;
  let genuine = false;
  try {
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: options.trustedKey }, format: "jwk" });
    genuine =
      sha256(safepayCanonical(signed)) === attestation.hash &&
      verifySignature(null, Buffer.from(`${SAFEPAY_PRECHECK}\n${attestation.hash}`, "utf8"), key, Buffer.from(attestation.signature, "base64"));
  } catch {
    genuine = false;
  }
  if (!genuine) throw new SafePayError("SAFEPAY_ATTESTATION_INVALID", "the attestation is not signed by the pinned SafePay key", "compare the pinned key with SafePay's keys document");

  const said = plain(signed) as { v?: unknown; check?: unknown; validUntil?: unknown; decision?: { verdict?: unknown }; terms?: { amountMinor?: unknown; currency?: unknown; payeeSha256?: unknown }; movedMoney?: unknown };
  const verdict = said.decision?.verdict;
  const until = typeof said.validUntil === "string" ? Date.parse(said.validUntil) : Number.NaN;
  const mismatch =
    said.v !== SAFEPAY_PRECHECK ||
    (verdict !== "allow" && verdict !== "hold" && verdict !== "block") ||
    plain(result.verdict) !== verdict ||
    said.terms?.amountMinor !== String(question.cents) ||
    said.terms?.currency !== question.currency.toUpperCase() ||
    said.terms?.payeeSha256 !== sha256(question.payee.trim().toLowerCase()) ||
    said.movedMoney !== false ||
    typeof said.check !== "string" ||
    Number.isNaN(until) ||
    until <= (options.now?.() ?? new Date()).getTime();
  if (mismatch) throw new SafePayError("SAFEPAY_ATTESTATION_MISMATCH", "the attestation is about another payment, another verdict, or has expired", "ask SafePay again for exactly this payment");

  const passed: Record<string, boolean> = {};
  const checks = plain(result.checks);
  if (Array.isArray(checks)) {
    for (const c of checks) {
      if (isRecord(c) && typeof c.name === "string" && typeof c.passed === "boolean") passed[c.name] = (passed[c.name] ?? true) && c.passed;
    }
  }
  const reasons = plain(result.reasons);
  return {
    verdict: verdict as SafePayAnswer["verdict"],
    checkId: said.check as string,
    reasons: Array.isArray(reasons) ? reasons.filter((r): r is string => typeof r === "string") : [],
    passed,
    validUntil: said.validUntil as string,
  };
}

/**
 * SafePay's answer as KYP checks, and the level they reach (spec 5). `payee.verify` is claimed
 * only when SafePay reported its merchant check, `intent.match` only when it reported its
 * reasoning check: the level states what ran.
 */
export function toKypChecks(answer: SafePayAnswer): { checks: Check[]; level: 0 | 1 | 2 } {
  const bad = answer.verdict === "block" ? "fail" : "flag";
  const one = (type: string, ok: boolean, code: string): Check => (ok ? { type, result: "pass" } : { type, result: bad, code });
  const checks: Check[] = [];
  const merchant = answer.passed.merchant;
  const reasoning = answer.passed.reasoning;
  // A check that did not pass while SafePay allowed is still a flag: never a pass it did not earn.
  const soft = (ok: boolean, type: string, code: string): Check => (ok ? { type, result: "pass" } : { type, result: answer.verdict === "block" ? "fail" : "flag", code });
  if (merchant !== undefined) checks.push(soft(merchant, "payee.verify", "MERCHANT_NOT_VERIFIED"));
  if (merchant !== undefined && reasoning !== undefined) checks.push(soft(reasoning, "intent.match", "INTENT_NOT_MATCHED"));
  checks.push(one(SAFEPAY_CHECK, answer.verdict === "allow", answer.verdict === "block" ? "SAFEPAY_BLOCK" : "SAFEPAY_HOLD"));
  return { checks, level: merchant === undefined ? 0 : reasoning === undefined ? 1 : 2 };
}
