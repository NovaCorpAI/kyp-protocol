/**
 * KYP on the Machine Payments Protocol, Stellar charge method (spec 7.5).
 *
 * MPP has no facilitator: the client signs a SEP-41 transfer and the server
 * broadcasts it. The verdict therefore has two places to stand.
 *
 * - The paying side asks the evaluator when the challenge arrives, before it
 *   signs anything ({@link kypMppClient}). No allow, no signature.
 * - The charging side reads the transfer the client signed and refuses it
 *   unless a verdict from an evaluator it trusts covers that exact transfer
 *   ({@link checkChargeVerdict}, {@link requireVerdict}).
 *
 * The verdict travels in the `KYP-Verdict` request header, next to MPP's own
 * `Authorization: Payment` credential. This package reads MPP's wire format;
 * it does not verify or settle payments, which stays with `mppx` and
 * `@stellar/mpp`.
 */
import { Address, Networks, scValToNative, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import type { KypClient, PaymentCheck } from "kyp-agent";
import { verifyVerdict, type KypErrorCode, type Verdict } from "kyp-protocol";

/** Request header that carries the verdict: base64url of the verdict's JSON. */
export const KYP_VERDICT_HEADER = "KYP-Verdict";
/** `rail.protocol` of a payment made over MPP. */
export const MPP_PROTOCOL = "mpp";

/** The `request` of an MPP challenge for the Stellar charge method. */
export interface StellarChargeRequest {
  /** Integer amount in the token's smallest unit. */
  amount: string;
  /** SEP-41 token contract (C...). */
  currency: string;
  /** Account that is paid (G... or C...). */
  recipient: string;
  methodDetails?: { network?: string; [key: string]: unknown };
  [key: string]: unknown;
}

const INTEGER = /^(0|[1-9]\d*)$/;

/**
 * Describes an MPP Stellar charge the way the evaluator is asked about it. The
 * offer is the challenge's request, as JSON, so the verdict is bound to it.
 *
 * @throws TypeError when the request names no network, or its amount is not an integer string.
 */
export function mppPayment(input: {
  /** The paying account (G... or C...), or already CAIP-10. */
  payer: string;
  request: StellarChargeRequest;
  /** Decimals of the token on that network. Never guessed: USDC has 7 on Stellar. */
  decimals: number;
  context?: string;
}): PaymentCheck {
  const { request, decimals } = input;
  const network = request.methodDetails?.network;
  if (typeof network !== "string" || !network.startsWith("stellar:")) throw new TypeError("the challenge names no Stellar network (request.methodDetails.network)");
  if (typeof request.amount !== "string" || !INTEGER.test(request.amount)) throw new TypeError("the challenge's amount must be an integer in the token's smallest unit, as a decimal string");
  if (!Number.isInteger(decimals) || decimals < 0) throw new TypeError("decimals must be a non-negative integer: the token's decimals on that network");
  const caip10 = (address: string): string => (address.startsWith(`${network}:`) ? address : `${network}:${address}`);
  return {
    payer: caip10(input.payer),
    payee: caip10(request.recipient),
    amount: { value: request.amount, asset: `${network}/sep41:${request.currency}`, decimals },
    rail: { protocol: MPP_PROTOCOL, network },
    offer: JSON.stringify(request),
    ...(input.context !== undefined && { context: input.context }),
  };
}

/** Encodes a verdict for the `KYP-Verdict` header. */
export function encodeVerdictHeader(verdict: Verdict): string {
  return Buffer.from(JSON.stringify(verdict), "utf8").toString("base64url");
}

/** Decodes a `KYP-Verdict` header. The value is untrusted: pass it to `verifyVerdict`. Returns undefined when it is not base64url JSON. */
export function decodeVerdictHeader(value: string): unknown {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  try {
    return JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/** Thrown inside the MPP client when the evaluator does not allow the payment: nothing was signed. */
export class KypPaymentRefused extends Error {
  /** The evaluator's check, a verification error, or why no verdict was obtained. */
  readonly code: string;
  readonly decision: "hold" | "block";
  /** On a hold: ask again with this once the owner has decided. */
  readonly review: string | undefined;
  readonly hint: string | undefined;
  constructor(decision: "hold" | "block", code: string, message: string, extra: { review?: string; hint?: string } = {}) {
    super(message);
    this.name = "KypPaymentRefused";
    this.decision = decision;
    this.code = code;
    this.review = extra.review;
    this.hint = extra.hint;
  }
}

/** The part of an MPP challenge this package reads. */
interface ChallengeLike {
  id: string;
  method: string;
  intent: string;
  request: Record<string, unknown>;
}

/** Reads `Authorization: Payment <base64url JSON>`, the credential of the MPP HTTP transport. */
function readCredential(authorization: string | null | undefined): { challenge?: { id?: unknown }; payload?: unknown } | undefined {
  const match = /^Payment\s+([A-Za-z0-9_\-+/=]+)\s*$/i.exec(authorization ?? "");
  if (!match) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(match[1]!, "base64url").toString("utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as { challenge?: { id?: unknown }; payload?: unknown }) : undefined;
  } catch {
    return undefined;
  }
}

export interface KypMppClientOptions {
  /** The owner's evaluator, from `createKypClient` of `kyp-agent`. */
  kyp: KypClient;
  /** The account the MPP method pays from (G... or C...). */
  payer: string;
  /** Decimals of the token. */
  decimals: number;
  /** The task these payments serve, passed to the evaluator. */
  context?: string;
  /** The `review` of an earlier hold, per challenge, to learn what the owner decided. */
  reviewFor?: (payment: PaymentCheck) => string | undefined;
  /** The fetch to wrap. Defaults to the global one. */
  fetch?: typeof globalThis.fetch;
}

/**
 * The two pieces an `mppx` client needs to pay only what KYP allows. Spread
 * the result into `Mppx.create({ methods, ...kypMppClient(...) })`.
 *
 * `onChallenge` asks the evaluator before a credential exists and throws
 * {@link KypPaymentRefused} on a hold or a block, so the method never signs.
 * `fetch` adds the verdict to the request that carries the credential.
 */
export function kypMppClient(options: KypMppClientOptions): {
  onChallenge: (challenge: ChallengeLike, helpers: { createCredential: () => Promise<string> }) => Promise<string>;
  fetch: typeof globalThis.fetch;
} {
  const baseFetch = options.fetch ?? globalThis.fetch;
  /** Verdicts obtained and not yet sent, by challenge id. */
  const allowed = new Map<string, Verdict>();
  return {
    async onChallenge(challenge, { createCredential }) {
      if (challenge.method !== "stellar" || challenge.intent !== "charge") {
        throw new KypPaymentRefused("block", "MPP_METHOD_UNSUPPORTED", `KYP does not cover the MPP method ${challenge.method}.${challenge.intent}`, { hint: "only stellar.charge is covered; do not pay" });
      }
      let payment: PaymentCheck;
      try {
        payment = mppPayment({ payer: options.payer, request: challenge.request as StellarChargeRequest, decimals: options.decimals, ...(options.context !== undefined && { context: options.context }) });
      } catch (error) {
        throw new KypPaymentRefused("block", "MPP_CHALLENGE_UNREADABLE", (error as Error).message, { hint: "do not pay" });
      }
      const review = options.reviewFor?.(payment);
      const outcome = await options.kyp.check(review === undefined ? payment : { ...payment, review });
      if (outcome.decision === "hold") {
        throw new KypPaymentRefused("hold", outcome.code, "the payment is held for the account's owner", { ...(outcome.review !== undefined && { review: outcome.review }), hint: "nothing was signed; ask again with the review reference once the owner has decided" });
      }
      if (outcome.decision === "block") {
        throw new KypPaymentRefused("block", outcome.code, outcome.message, { hint: outcome.hint ?? "nothing was signed" });
      }
      allowed.set(challenge.id, outcome.verdict);
      return createCredential();
    },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      const id = readCredential(headers.get("authorization"))?.challenge?.id;
      const verdict = typeof id === "string" ? allowed.get(id) : undefined;
      if (verdict === undefined) return baseFetch(input, init);
      allowed.delete(id as string);
      headers.set(KYP_VERDICT_HEADER, encodeVerdictHeader(verdict));
      return baseFetch(input, { ...init, headers });
    }) as typeof globalThis.fetch,
  };
}

/** The transfer a pull-mode credential asks the server to broadcast. */
export interface SignedTransfer {
  from: string;
  to: string;
  /** Integer amount in the token's smallest unit. */
  amount: string;
  /** The token contract the transfer is called on. */
  currency: string;
}

/**
 * Reads the one SEP-41 `transfer(from, to, amount)` of a transaction envelope.
 * Returns undefined for anything else: more than one operation, another
 * function, a fee bump, a network this package does not know. A server that cannot read the payment does not vouch for it.
 */
export function readTransfer(transactionXdr: string, network = "stellar:testnet"): SignedTransfer | undefined {
  const passphrase = PASSPHRASES[network];
  if (passphrase === undefined) return undefined;
  try {
    const tx = TransactionBuilder.fromXDR(transactionXdr, passphrase);
    if ("innerTransaction" in tx || tx.operations.length !== 1) return undefined;
    const operation = tx.operations[0]!;
    if (operation.type !== "invokeHostFunction") return undefined;
    // The SDK changed how XDR unions are read between majors 15 and 17: fields
    // were methods and became properties. Both are read here.
    const call = field(operation.func, "invokeContract");
    if (call === undefined) return undefined;
    const args = field(call, "args");
    if (String(field(call, "functionName")) !== "transfer" || !Array.isArray(args) || args.length !== 3) return undefined;
    const amount: unknown = scValToNative(args[2] as xdr.ScVal);
    if (typeof amount !== "bigint" || amount < 0n) return undefined;
    return {
      currency: Address.fromScAddress(field(call, "contractAddress") as xdr.ScAddress).toString(),
      from: Address.fromScVal(args[0] as xdr.ScVal).toString(),
      to: Address.fromScVal(args[1] as xdr.ScVal).toString(),
      amount: amount.toString(),
    };
  } catch {
    return undefined;
  }
}

const PASSPHRASES: Readonly<Record<string, string>> = { "stellar:testnet": Networks.TESTNET, "stellar:pubnet": Networks.PUBLIC };

/** Reads a field of an XDR value, whether the SDK exposes it as a method or as a property. */
function field(value: unknown, name: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  const member = (value as Record<string, unknown>)[name];
  // Called on its own object: the older SDK's accessors read `this`.
  return typeof member === "function" ? (member as (this: unknown) => unknown).call(value) : member;
}

export type MppGateErrorCode =
  | KypErrorCode
  | "KYP_VERDICT_MISSING"
  | "KYP_VERDICT_UNREADABLE"
  | "KYP_PAYMENT_UNREADABLE"
  | "KYP_PUSH_UNSUPPORTED";

export interface ChargeGateOptions {
  /** Base64 public keys of the evaluators this server accepts. */
  trustedKeys: readonly string[];
  /** CAIP-2 network the server charges on, for example `stellar:testnet`. */
  network: string;
  /** Decimals of the token the server charges in. */
  decimals: number;
  /** Lowest conformance level accepted. Defaults to 0. */
  minLevel?: 0 | 1 | 2;
  /** Current time, for tests. */
  now?: () => Date;
  /**
   * Verdict ids already used, so one verdict pays once (spec 6, step 9). Defaults
   * to memory, which is right for one process only.
   */
  used?: { has(id: string): boolean | Promise<boolean>; add(id: string): void | Promise<void> };
}

export type ChargeGateResult =
  /** No credential: the request is not a payment yet. Let MPP answer with its challenge. */
  | { ok: true; paying: false }
  /** A credential whose transfer a trusted verdict covers. Let MPP verify and settle it. */
  | { ok: true; paying: true; verdict: Verdict; transfer: SignedTransfer }
  | { ok: false; status: 403; error: { code: MppGateErrorCode; message: string; hint: string } };

/**
 * Decides whether a request may go on to MPP's own verification. Reads the
 * transfer the client signed and requires a verdict for exactly that transfer.
 * Never throws for a bad request: anything that is not `ok` is a refusal.
 *
 * @throws TypeError when `trustedKeys` is empty: a gate that trusts nobody is a misconfiguration.
 */
export function createChargeGate(options: ChargeGateOptions): (headers: { authorization?: string | null | undefined; verdict?: string | null | undefined }) => Promise<ChargeGateResult> {
  if (options.trustedKeys.length === 0) throw new TypeError("trustedKeys is empty: list the evaluators this server accepts");
  if (PASSPHRASES[options.network] === undefined) throw new TypeError("network must be stellar:testnet or stellar:pubnet");
  if (!Number.isInteger(options.decimals) || options.decimals < 0) throw new TypeError("decimals must be a non-negative integer");
  const trustedKeys = [...options.trustedKeys];
  const memory = new Set<string>();
  const used = options.used ?? { has: (id: string) => memory.has(id), add: (id: string) => void memory.add(id) };
  const refuse = (code: MppGateErrorCode, message: string, hint: string): ChargeGateResult => ({ ok: false, status: 403, error: { code, message, hint } });
  const { network } = options;

  return async ({ authorization, verdict: verdictHeader }) => {
    if (!/^Payment\s/i.test(authorization ?? "")) return { ok: true, paying: false };
    const credential = readCredential(authorization);
    const payload = credential?.payload as { type?: unknown; transaction?: unknown } | undefined;
    if (!payload || typeof payload !== "object") return refuse("KYP_PAYMENT_UNREADABLE", "the payment credential could not be read", "send the credential the MPP client produced, unchanged");
    // In push mode the money has moved before this server sees anything: there is nothing left to refuse.
    if (payload.type !== "transaction" || typeof payload.transaction !== "string") {
      return refuse("KYP_PUSH_UNSUPPORTED", "this server takes pull-mode payments only", "use mode: 'pull', so the payment is checked before it is broadcast");
    }
    const transfer = readTransfer(payload.transaction, network);
    if (!transfer) return refuse("KYP_PAYMENT_UNREADABLE", "the transaction is not a single token transfer", "send one SEP-41 transfer and nothing else");
    if (!verdictHeader) return refuse("KYP_VERDICT_MISSING", "this server settles nothing without a KYP verdict", `ask the payer's evaluator (kyp_check_payment) and send the verdict in the ${KYP_VERDICT_HEADER} header`);
    const verdict = decodeVerdictHeader(verdictHeader);
    if (verdict === undefined) return refuse("KYP_VERDICT_UNREADABLE", `the ${KYP_VERDICT_HEADER} header is not base64url JSON`, "encode the verdict with encodeVerdictHeader");
    const checked = await verifyVerdict(verdict, {
      trustedKeys,
      payment: {
        payer: `${network}:${transfer.from}`,
        payee: `${network}:${transfer.to}`,
        amount: { value: transfer.amount, asset: `${network}/sep41:${transfer.currency}`, decimals: options.decimals },
        rail: { protocol: MPP_PROTOCOL, network },
      },
      hasSettled: (id) => used.has(id),
      ...(options.minLevel !== undefined && { minLevel: options.minLevel }),
      ...(options.now && { now: options.now() }),
    });
    if (!checked.ok) return refuse(checked.error.code, checked.error.message, checked.error.hint ?? "ask the evaluator again for this exact payment");
    if (checked.decision !== "allow") return refuse("KYP_HOLD_PENDING", "the verdict holds this payment for the account's owner", "pay once the owner has approved it");
    // Marked before settlement: a verdict whose settlement then fails is spent. The payer asks again.
    await used.add(checked.verdict.body.id);
    return { ok: true, paying: true, verdict: checked.verdict, transfer };
  };
}

/** The request and response shapes this middleware touches: Express, and anything shaped like it. */
interface HttpRequestLike {
  headers: Record<string, string | string[] | undefined>;
}
interface HttpResponseLike {
  status(code: number): HttpResponseLike;
  json(body: unknown): unknown;
}

/**
 * Express middleware: put it before the MPP handler of a paid route.
 *
 * ```ts
 * app.get("/data", requireVerdict({ trustedKeys, network: "stellar:testnet", decimals: 7 }), mppx.charge({ amount: "0.01" }), handler);
 * ```
 *
 * A request with no credential passes, so MPP still answers with its 402
 * challenge. A credential without a valid verdict gets 403 and a typed error,
 * and never reaches MPP.
 */
export function requireVerdict(options: ChargeGateOptions & { onAllowed?: (info: { verdict: Verdict; transfer: SignedTransfer }) => void }): (req: HttpRequestLike, res: HttpResponseLike, next: (error?: unknown) => void) => void {
  const gate = createChargeGate(options);
  const one = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);
  return (req, res, next) => {
    gate({ authorization: one(req.headers.authorization), verdict: one(req.headers[KYP_VERDICT_HEADER.toLowerCase()]) }).then((result) => {
      if (!result.ok) return void res.status(result.status).json(result.error);
      if (result.paying) options.onAllowed?.({ verdict: result.verdict, transfer: result.transfer });
      next();
    }, next);
  };
}
