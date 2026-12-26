/**
 * What this evaluator decides, apart from how it is served.
 *
 * Level 0 first, with the owner's own list and cap: a payment those refuse never costs a
 * question to SafePay. Then SafePay is asked, and its signed answer becomes the verdict's
 * `payee.verify` and `intent.match`. If SafePay cannot be asked, or its answer does not hold
 * up, the verdict is a block: this evaluator never allows on its own what it promised to check.
 */
import { newVerdictId, sha256Hex, signVerdict, type Check, type Verdict, type VerdictBody } from "kyp-protocol";
import { askSafePay, SAFEPAY_CHECK, SafePayError, toCents, toKypChecks, type SafePayOptions } from "./safepay.ts";

export interface Vendor {
  /** CAIP-10 account the owner pays. */
  account: string;
  /** Who that is, as the owner knows it. */
  name: string;
  url?: string;
}

export interface EvaluatorConfig {
  /** CAIP-10 account this evaluator answers for. */
  payer: string;
  vendors: Vendor[];
  /** Largest single payment, in the asset's smallest unit. */
  maxPerPayment: bigint;
  /** What SafePay calls the asset: `USDC`. */
  currency: string;
  /** What SafePay calls the network: `stellar`. */
  network: string;
  seed: Uint8Array;
  key: string;
  id: string;
  safepay: SafePayOptions;
  now?: () => Date;
}

export interface AskedPayment {
  payer: string;
  payee: string;
  amount: { value: string; asset: string; decimals: number };
  rail: { protocol: string; network: string };
  /** What the owner asked the agent to do. SafePay judges the payment against it. */
  context?: string | undefined;
}

export type Decided = { ok: true; verdict: Verdict } | { ok: false; error: { code: string; message: string; hint: string } };

const VALID_MS = 5 * 60_000;

export async function decide(payment: AskedPayment, config: EvaluatorConfig): Promise<Decided> {
  if (payment.payer !== config.payer) {
    return { ok: false, error: { code: "PAYER_NOT_SERVED", message: "this evaluator does not answer for that account", hint: "ask the evaluator of the paying account" } };
  }
  const now = config.now?.() ?? new Date();
  const vendor = config.vendors.find((v) => v.account === payment.payee);
  const checks: Check[] = [
    vendor ? { type: "policy.payee", result: "pass" } : { type: "policy.payee", result: "fail", code: "PAYEE_NOT_ALLOWED" },
    BigInt(payment.amount.value) <= config.maxPerPayment ? { type: "policy.limits", result: "pass" } : { type: "policy.limits", result: "fail", code: "ABOVE_PAYMENT_CAP" },
  ];
  let decision: VerdictBody["decision"] = "block";
  let level: VerdictBody["level"] = 0;
  let hold: VerdictBody["hold"];
  let expires = now.getTime() + VALID_MS;

  if (checks.every((c) => c.result === "pass") && vendor) {
    if (payment.context === undefined || payment.context.trim() === "") {
      checks.push({ type: SAFEPAY_CHECK, result: "fail", code: "CONTEXT_REQUIRED" });
    } else {
      try {
        const answer = await askSafePay(
          {
            payee: payment.payee.split(":").pop()!,
            cents: toCents(payment.amount.value, payment.amount.decimals),
            currency: config.currency,
            network: config.network,
            merchantName: vendor.name,
            ...(vendor.url !== undefined && { merchantUrl: vendor.url }),
            task: payment.context,
          },
          { ...config.safepay, now: () => now },
        );
        const mapped = toKypChecks(answer);
        checks.push(...mapped.checks);
        level = mapped.level;
        decision = answer.verdict;
        if (answer.verdict === "hold") hold = { route: "human", ref: answer.checkId };
        expires = Math.min(expires, Date.parse(answer.validUntil));
      } catch (error) {
        // Fail closed, and say why in a code a machine can read.
        checks.push({ type: SAFEPAY_CHECK, result: "fail", code: error instanceof SafePayError ? error.code : "SAFEPAY_UNREACHABLE" });
      }
    }
  }

  const policyHash = await sha256Hex(
    JSON.stringify({ payer: config.payer, vendors: config.vendors, maxPerPayment: String(config.maxPerPayment), safepayKey: config.safepay.trustedKey }),
  );
  const body: VerdictBody = {
    v: "kyp-verdict-0",
    id: newVerdictId(),
    issuedAt: now.toISOString(),
    expiresAt: new Date(expires).toISOString(),
    decision,
    level,
    checks,
    evaluator: { id: config.id, alg: "ed25519", key: config.key },
    payer: payment.payer,
    payee: { account: payment.payee },
    amount: payment.amount,
    rail: payment.rail,
    policyHash,
    ...(hold !== undefined && { hold }),
  };
  return { ok: true, verdict: await signVerdict(body, config.seed) };
}
