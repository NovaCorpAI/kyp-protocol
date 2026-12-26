/**
 * KYP in front of any x402 client that lets you choose the fetch it sends
 * through. The client stays as it is: it reads the 402, signs, and retries with
 * the `PAYMENT-SIGNATURE` header. This fetch stops that retry, asks the
 * owner's evaluator about the payment the header really carries, and lets it
 * leave only with a verified `allow`, with the verdict attached.
 */
import type { Verdict } from "kyp-protocol";
import { withVerdict, x402Payment, type KypClient, type PaymentCheck, type X402Requirement } from "./index.ts";

/** The header an x402 v2 client sends its signed payment in. */
const PAYMENT_HEADER = "payment-signature";
/** The header of x402 v1. Its payload does not carry the accepted requirement, so it is refused. */
const LEGACY_PAYMENT_HEADER = "x-payment";

export type X402RefusalCode = "X402_PAYMENT_UNREADABLE" | "X402_VERSION_UNSUPPORTED";

/** Thrown by {@link kypX402Fetch} when the payment may not leave. The signed payment was not sent. */
export class KypPaymentRefused extends Error {
  /** The evaluator's check, a verification error, an agent block code, or an {@link X402RefusalCode}. */
  readonly code: string;
  readonly decision: "hold" | "block";
  /** On a hold: the reference the owner decides on. Paying again asks what they decided. */
  readonly review: string | undefined;
  readonly hint: string | undefined;
  /** The evaluator's verdict, when it answered with one. */
  readonly verdict: Verdict | undefined;
  constructor(decision: "hold" | "block", code: string, message: string, extra: { review?: string; hint?: string; verdict?: Verdict } = {}) {
    super(message);
    this.name = "KypPaymentRefused";
    this.decision = decision;
    this.code = code;
    this.review = extra.review;
    this.hint = extra.hint;
    this.verdict = extra.verdict;
  }
}

export interface KypX402FetchOptions {
  kyp: KypClient;
  /** The paying account: an address on the payment's network, or already CAIP-10. */
  payer: string;
  /** The asset's decimals on that network. Never guessed: USDC has 7 on Stellar and 6 on EVM chains. */
  decimals: number;
  /** CAIP-19 id of the asset, when the default for the network is not right. */
  assetId?: string;
  /** The task these payments serve, passed to the evaluator. */
  context?: string;
  /**
   * The `review` of an earlier hold for this payment. Without it, this fetch
   * remembers the reference of each hold and uses it when the same payment
   * (same payee, asset, amount and offer) is tried again.
   */
  reviewFor?: (payment: PaymentCheck) => string | undefined;
  /** The fetch to send through. Defaults to the global one. */
  fetch?: typeof globalThis.fetch;
}

function decodeHeader(value: string): unknown {
  const bytes = Uint8Array.from(atob(value.trim()), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

function encodeHeader(payload: unknown): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(JSON.stringify(payload))) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** The requirement a signed x402 v2 payment says it pays. */
function acceptedOf(payload: unknown): X402Requirement | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const accepted = (payload as { accepted?: unknown }).accepted;
  if (typeof accepted !== "object" || accepted === null || Array.isArray(accepted)) return undefined;
  const { network, asset, amount, payTo } = accepted as Record<string, unknown>;
  return isText(network) && isText(asset) && isText(amount) && isText(payTo) ? (accepted as X402Requirement) : undefined;
}

const headersOf = (input: RequestInfo | URL, init: RequestInit | undefined): Headers =>
  new Headers(init?.headers ?? (typeof input === "object" && "headers" in input ? input.headers : undefined));

/**
 * Wraps a fetch so that no x402 payment leaves without the evaluator's
 * `allow`. Requests that carry no payment pass through untouched.
 *
 * It fails closed: a payment header it cannot read, an x402 v1 payment, an
 * evaluator that is down or a verdict that does not verify all end in
 * {@link KypPaymentRefused}, and the request is not sent.
 *
 * The client has already signed when this runs. What KYP stops here is the
 * signed payment reaching the store; a signature that never left pays nothing.
 *
 * @throws KypPaymentRefused on a hold or a block.
 * @throws TypeError when `decimals` is not a non-negative integer.
 */
export function kypX402Fetch(options: KypX402FetchOptions): typeof globalThis.fetch {
  if (!Number.isInteger(options.decimals) || options.decimals < 0) throw new TypeError("decimals must be a non-negative integer: the asset's decimals on that network");
  const send = options.fetch ?? globalThis.fetch;
  const held = new Map<string, string>();
  const keyOf = (p: PaymentCheck): string => [p.payee, p.amount.asset, p.amount.value, p.offer ?? ""].join("\n");

  return async (input, init) => {
    const headers = headersOf(input, init);
    if (headers.has(LEGACY_PAYMENT_HEADER) && !headers.has(PAYMENT_HEADER)) {
      throw new KypPaymentRefused("block", "X402_VERSION_UNSUPPORTED", "an x402 v1 payment does not say which requirement it pays", { hint: "use an x402 v2 client; the payment was not sent" });
    }
    const signed = headers.get(PAYMENT_HEADER);
    if (signed === null) return send(input, init);

    let payload: object;
    let payment: PaymentCheck;
    try {
      const decoded = decodeHeader(signed);
      const accepted = acceptedOf(decoded);
      if (!accepted) throw new TypeError("the payment does not carry the requirement it accepted");
      payload = decoded as object;
      payment = x402Payment({ payer: options.payer, accepted, decimals: options.decimals, ...(options.assetId !== undefined && { assetId: options.assetId }), ...(options.context !== undefined && { context: options.context }) });
    } catch (error) {
      throw new KypPaymentRefused("block", "X402_PAYMENT_UNREADABLE", error instanceof Error ? error.message : String(error), { hint: "a payment that cannot be read cannot be checked; it was not sent" });
    }

    const key = keyOf(payment);
    const review = options.reviewFor?.(payment) ?? held.get(key);
    const outcome = await options.kyp.check(review === undefined ? payment : { ...payment, review });
    if (outcome.decision === "hold") {
      if (outcome.review !== undefined) held.set(key, outcome.review);
      throw new KypPaymentRefused("hold", outcome.code, "the payment is held for the account's owner", {
        ...(outcome.review !== undefined && { review: outcome.review }),
        hint: "the payment was not sent; pay again once the owner has decided",
        verdict: outcome.verdict,
      });
    }
    held.delete(key);
    if (outcome.decision === "block") {
      throw new KypPaymentRefused("block", outcome.code, outcome.message, { ...(outcome.hint !== undefined && { hint: outcome.hint }), ...(outcome.verdict !== undefined && { verdict: outcome.verdict }) });
    }
    headers.set(PAYMENT_HEADER, encodeHeader(withVerdict(payload, outcome.verdict)));
    return send(input, { ...init, headers });
  };
}
