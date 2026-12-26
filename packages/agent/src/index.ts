/**
 * KYP for the paying side (spec 4.2, 6 and 7.1): ask the owner's evaluator
 * before a payment, verify what comes back, and pay only on a verified allow.
 *
 * Everything here fails closed. An evaluator that cannot be reached, an answer
 * that is not a verdict, a verdict signed by a key the caller did not list, or
 * one written for another payment: each is a block, with a code that says why.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { kypVerdictExtension, verifyVerdict, type Amount, type Rail, type Verdict } from "kyp-protocol";

/** The MCP tool every KYP evaluator answers (spec 7.1). */
export const KYP_TOOL_NAME = "kyp_check_payment";

/** A Stellar smart account authorization the agent already signed (spec 7.2). */
export interface StellarAuthorization {
  /** Base64 XDR of the Soroban authorization entry. */
  entry: string;
  /** Ledger the signatures expire at. */
  expiration: number;
  /** Context rule ids of the smart account the payment is made under. */
  ruleIds: number[];
}

/** The payment the agent is about to make, as the evaluator is asked about it. */
export interface PaymentCheck {
  /** Paying account, CAIP-10. */
  payer: string;
  /** Account that would receive the funds, CAIP-10. */
  payee: string;
  /** Integer amount in the asset's smallest unit. Never a fraction. */
  amount: Amount;
  rail: Rail;
  /** The payee's offer exactly as received. */
  offer?: string;
  /** The task this payment serves, in the agent's words. */
  context?: string;
  /** The `review` of an earlier hold for this same payment, to learn what the owner decided. */
  review?: string;
  authorization?: StellarAuthorization;
}

/** Why a payment must not be made when no verified verdict allows it. */
export type AgentBlockCode =
  | "EVALUATOR_UNREACHABLE"
  | "EVALUATOR_TIMEOUT"
  | "EVALUATOR_ANSWER_UNREADABLE"
  | "NO_VERDICT"
  | "PAY_FAILED";

export type CheckOutcome =
  | {
      decision: "allow";
      /** Verified: signed by a trusted evaluator, for this exact payment, not expired. */
      verdict: Verdict;
      /** Stellar smart accounts: the authorization with the evaluator's signature added. */
      authorization?: string;
    }
  | {
      decision: "hold";
      verdict: Verdict;
      /** The check that asked for a person. */
      code: string;
      /** Ask again with this as `review` once the owner has decided. */
      review?: string;
    }
  | {
      decision: "block";
      /** The failed check, the verification error, or an {@link AgentBlockCode}. */
      code: string;
      message: string;
      hint?: string;
      /** Present when the evaluator did answer with a verdict. */
      verdict?: Verdict;
    };

export interface KypClientOptions {
  /** The evaluator's MCP endpoint over Streamable HTTP, for example `https://evaluator.example/mcp`. */
  evaluatorUrl?: string | URL;
  /**
   * Base64 public keys of the evaluators the owner configured. Trust comes from
   * this list only: a verdict signed by any other key is a block.
   */
  trustedKeys: readonly string[];
  /** Milliseconds to wait for the evaluator. Defaults to 15000. */
  timeoutMs?: number;
  /** Current time, for tests. Defaults to the system clock. */
  now?: () => Date;
  /** Opens the transport to the evaluator. Replaces `evaluatorUrl`. */
  connect?: () => Transport | Promise<Transport>;
}

export interface KypClient {
  /** Asks the evaluator about one payment. Never throws for a refusal: read `decision`. */
  check(payment: PaymentCheck): Promise<CheckOutcome>;
}

const DEFAULT_TIMEOUT_MS = 15_000;

const block = (code: string, message: string, hint?: string, verdict?: Verdict): CheckOutcome => ({
  decision: "block",
  code,
  message,
  ...(hint !== undefined && { hint }),
  ...(verdict !== undefined && { verdict }),
});

/** The check that decided a verdict: the first failure, or else the first flag. */
function decidingCheck(verdict: Verdict): string {
  const { checks, decision } = verdict.body;
  return (checks.find((c) => c.result === "fail") ?? checks.find((c) => c.result === "flag"))?.code ?? decision.toUpperCase();
}

function readAnswer(result: unknown): Record<string, unknown> | undefined {
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  const text = (content[0] as { text?: unknown } | undefined)?.text;
  if (typeof text !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A client for one owner's evaluator.
 *
 * @throws TypeError when `trustedKeys` is empty or there is no way to reach the evaluator: a
 * misconfigured client must not look like one that works.
 */
export function createKypClient(options: KypClientOptions): KypClient {
  if (options.trustedKeys.length === 0) throw new TypeError("trustedKeys is empty: list the public key of the evaluator the owner configured");
  if (options.connect === undefined && options.evaluatorUrl === undefined) throw new TypeError("set evaluatorUrl (or connect): the evaluator's MCP endpoint");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError("timeoutMs must be a positive number of milliseconds");
  const url = options.evaluatorUrl === undefined ? undefined : new URL(options.evaluatorUrl);
  if (url !== undefined && url.protocol !== "http:" && url.protocol !== "https:") throw new TypeError("evaluatorUrl must be an http or https address");
  const connect = options.connect ?? (() => new StreamableHTTPClientTransport(url!));
  const trustedKeys = [...options.trustedKeys];

  async function ask(payment: PaymentCheck): Promise<{ result: unknown } | { failure: CheckOutcome }> {
    const client = new Client({ name: "kyp-agent", version: "0.0.1" });
    try {
      await client.connect(await connect(), { timeout: timeoutMs });
      return { result: await client.callTool({ name: KYP_TOOL_NAME, arguments: { ...payment } }, undefined, { timeout: timeoutMs }) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const timedOut = /timed? ?out/i.test(message);
      return {
        failure: block(
          timedOut ? "EVALUATOR_TIMEOUT" : "EVALUATOR_UNREACHABLE",
          `the evaluator did not answer: ${message}`,
          "do not pay; try again later or tell the account's owner",
        ),
      };
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  return {
    async check(payment) {
      const asked = await ask(payment);
      if ("failure" in asked) return asked.failure;
      const answer = readAnswer(asked.result);
      if (!answer) return block("EVALUATOR_ANSWER_UNREADABLE", "the evaluator's answer was not JSON", "do not pay; check that evaluatorUrl is a KYP evaluator");
      // No verdict at all is a block (spec 4.2). The evaluator's own typed error says why.
      if (answer.verdict === undefined) {
        return block(
          typeof answer.code === "string" ? answer.code : "NO_VERDICT",
          typeof answer.message === "string" ? answer.message : "the evaluator returned no verdict",
          typeof answer.hint === "string" ? answer.hint : "do not pay",
        );
      }
      // The verdict is checked before it is believed, whatever it says (spec 6).
      const checked = await verifyVerdict(answer.verdict, {
        trustedKeys,
        payment: { payer: payment.payer, payee: payment.payee, amount: payment.amount, rail: payment.rail },
        ...(payment.offer !== undefined && { offer: payment.offer }),
        ...(options.now && { now: options.now() }),
      });
      if (!checked.ok) {
        const { code, message, hint } = checked.error;
        // A hold or a block that is authentic reads as such; anything else is a refusal to believe it.
        const verdict = answer.verdict as Verdict;
        if (code === "KYP_HOLD_PENDING") {
          const ref = verdict.body.hold?.ref;
          return { decision: "hold", verdict, code: decidingCheck(verdict), ...(ref !== undefined && { review: ref }) };
        }
        if (code === "KYP_BLOCKED") return block(decidingCheck(verdict), message, "do not pay", verdict);
        return block(code, message, hint ?? "do not pay");
      }
      const verdict = checked.verdict;
      if (checked.decision === "hold") {
        const ref = verdict.body.hold?.ref;
        return { decision: "hold", verdict, code: decidingCheck(verdict), ...(ref !== undefined && { review: ref }) };
      }
      return { decision: "allow", verdict, ...(typeof answer.authorization === "string" && { authorization: answer.authorization }) };
    },
  };
}

export type PayOutcome<T> =
  | { outcome: "paid"; verdict: Verdict; result: T }
  | { outcome: "held"; verdict: Verdict; code: string; review?: string }
  | { outcome: "blocked"; code: string; message: string; hint?: string; verdict?: Verdict };

/**
 * Makes a payment only if the evaluator allows it. `pay` receives the verified
 * verdict (and the co-signed authorization, on Stellar smart accounts) and is
 * never called on a hold or a block. If `pay` throws, the outcome is a block
 * with code `PAY_FAILED`: nothing is reported as paid that did not return.
 */
export async function payWithKyp<T>(
  client: KypClient,
  payment: PaymentCheck,
  pay: (allowed: { verdict: Verdict; authorization?: string }) => T | Promise<T>,
): Promise<PayOutcome<T>> {
  const outcome = await client.check(payment);
  if (outcome.decision === "block") {
    const { decision: _decision, ...rest } = outcome;
    return { outcome: "blocked", ...rest };
  }
  if (outcome.decision === "hold") {
    return { outcome: "held", verdict: outcome.verdict, code: outcome.code, ...(outcome.review !== undefined && { review: outcome.review }) };
  }
  try {
    const result = await pay({ verdict: outcome.verdict, ...(outcome.authorization !== undefined && { authorization: outcome.authorization }) });
    return { outcome: "paid", verdict: outcome.verdict, result };
  } catch (error) {
    return {
      outcome: "blocked",
      code: "PAY_FAILED",
      message: error instanceof Error ? error.message : String(error),
      hint: "the verdict allowed the payment but the rail did not complete it; nothing was confirmed as paid",
      verdict: outcome.verdict,
    };
  }
}

/** One entry of the `accepts` list of an x402 `PaymentRequired`. */
export interface X402Requirement {
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  [key: string]: unknown;
}

/** CAIP-19 asset namespace per CAIP-2 chain namespace, for the token standards x402 settles in. */
const ASSET_NAMESPACE: Readonly<Record<string, string>> = { stellar: "sep41", eip155: "erc20", solana: "token" };

/**
 * Describes an x402 requirement the way the evaluator is asked about it. The
 * offer is the requirement's exact JSON, so the verdict is bound to it.
 *
 * `decimals` is never guessed: USDC has 7 on Stellar and 6 on EVM chains.
 *
 * @throws TypeError when the amount is not an integer string, or the network's asset id cannot be
 * derived and `assetId` was not given.
 */
export function x402Payment(input: {
  /** The paying account: an address on the requirement's network, or already CAIP-10. */
  payer: string;
  accepted: X402Requirement;
  decimals: number;
  /** CAIP-19 id of the asset, when the default for the network is not right. */
  assetId?: string;
  context?: string;
}): PaymentCheck {
  const { accepted, decimals } = input;
  if (!/^(0|[1-9]\d*)$/.test(accepted.amount)) throw new TypeError("the requirement's amount must be an integer in the asset's smallest unit, as a decimal string");
  if (!Number.isInteger(decimals) || decimals < 0) throw new TypeError("decimals must be a non-negative integer: the asset's decimals on that network");
  const namespace = ASSET_NAMESPACE[accepted.network.split(":")[0] ?? ""];
  if (input.assetId === undefined && namespace === undefined) throw new TypeError(`no default asset id for network ${accepted.network}: pass assetId (CAIP-19)`);
  const caip10 = (address: string): string => (address.startsWith(`${accepted.network}:`) ? address : `${accepted.network}:${address}`);
  return {
    payer: caip10(input.payer),
    payee: caip10(accepted.payTo),
    amount: { value: accepted.amount, asset: input.assetId ?? `${accepted.network}/${namespace}:${accepted.asset}`, decimals },
    rail: { protocol: "x402", network: accepted.network },
    offer: JSON.stringify(accepted),
    ...(input.context !== undefined && { context: input.context }),
  };
}

/** Attaches a verdict to an x402 `PaymentPayload` under `extensions.kyp` (spec 7.2), keeping any other extension. */
export function withVerdict<P extends object>(payload: P & { extensions?: Record<string, unknown> }, verdict: Verdict): P & { extensions: Record<string, unknown> } {
  return { ...payload, extensions: { ...payload.extensions, kyp: kypVerdictExtension(verdict) } };
}

export { kypX402Fetch, KypPaymentRefused, type KypX402FetchOptions, type X402RefusalCode } from "./x402-fetch.ts";
