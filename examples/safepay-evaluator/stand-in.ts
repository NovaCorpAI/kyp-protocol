/**
 * A stand-in for SafePay Check, for tests and for `node check.ts` without an account.
 *
 * It is NOT SafePay and judges nothing: it answers by three fixed rules. What it does copy
 * exactly is the wire format: the same tool, the same JSON, and an attestation built and
 * signed the way SafePay's source does (safepay/connector.py and safepay/receipt.py, MIT),
 * with a throwaway key. That is what lets the connector's verification be tested for real.
 */
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import { numberToken, SAFEPAY_PRECHECK, safepayCanonical } from "./safepay.ts";

export type Tamper = "none" | "signature" | "amount" | "verdict" | "expired" | "unsigned" | "garbage" | "status-500";

export interface StandIn {
  url: string;
  /** base64url public key, as SafePay's keys document publishes it. */
  key: string;
  /** How many questions it was asked. */
  asked: () => number;
  tamper: (how: Tamper) => void;
  close: () => Promise<void>;
}

export const STAND_IN_AGENT_KEY = "spk_stand_in_not_a_real_key";

export async function startStandIn(port = 0): Promise<StandIn> {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = (publicKey.export({ format: "jwk" }) as { x: string }).x;
  let tamper: Tamper = "none";
  let asked = 0;
  let seq = 0;

  const answer = (args: Record<string, unknown>): string => {
    const merchant = String(args.merchant_name ?? "");
    const task = String(args.task ?? "");
    // Three fixed rules, so a test can ask for each outcome.
    const merchantOk = !/unverified/i.test(merchant);
    const intentOk = !/gift card/i.test(task);
    let verdict = !intentOk ? "block" : !merchantOk ? "hold" : "allow";
    const cents = Math.round(Number(args.amount) * 100);
    const payee = String(args.payee ?? "").trim().toLowerCase();
    const now = Date.now();
    const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+00:00").replace("+00:00", "Z");
    const check = `SC-${createHash("sha256").update(String(++seq)).digest("hex").slice(0, 10).toUpperCase()}`;
    const body = {
      v: SAFEPAY_PRECHECK,
      check,
      at: iso(now),
      validUntil: iso(tamper === "expired" ? now - 1000 : now + 15 * 60_000),
      issuer: { name: "SafePay stand-in", url: "http://127.0.0.1", signer: key, kid: "stand-in" },
      chain: { seq, hash: "0".repeat(64), prev: null },
      // Python writes a whole float as 0.0, JavaScript as 0: the connector must hash it as written.
      decision: { verdict, risk: numberToken(verdict === "allow" ? "0.0" : "0.5"), policyHash: "0".repeat(64) },
      terms: {
        amountMinor: String(tamper === "amount" ? cents + 1 : cents),
        currency: String(args.currency ?? "USD").toUpperCase(),
        payeeDomain: null,
        payeeSha256: createHash("sha256").update(payee).digest("hex"),
        merchantDomain: null,
        ...(args.network !== undefined && { network: String(args.network) }),
      },
      movedMoney: false,
    };
    const hash = createHash("sha256").update(safepayCanonical(body), "utf8").digest("hex");
    let signature = sign(null, Buffer.from(`${SAFEPAY_PRECHECK}\n${hash}`, "utf8"), privateKey).toString("base64");
    if (tamper === "signature") signature = Buffer.alloc(64, 1).toString("base64");
    if (tamper === "verdict") verdict = "allow"; // the answer says allow, the signed body says otherwise
    return safepayCanonical({
      verdict,
      check_id: check,
      risk: numberToken("0.0"),
      reasons: verdict === "allow" ? [] : [merchantOk ? "the payment does not serve the task" : "the merchant could not be verified"],
      checks: [
        { name: "policy", passed: true, detail: "within the account's rules" },
        { name: "merchant", passed: merchantOk, detail: "stand-in" },
        { name: "reasoning", passed: intentOk, detail: "stand-in" },
      ],
      moved_money: false,
      valid_until: body.validUntil,
      attestation: tamper === "unsigned" ? null : { body, hash, signature },
    });
  };

  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    req.on("end", () => {
      asked++;
      const send = (status: number, value: unknown): void => void res.writeHead(status, { "content-type": "application/json" }).end(typeof value === "string" ? value : JSON.stringify(value));
      if (tamper === "status-500") return send(500, { error: "down" });
      if (tamper === "garbage") return send(200, "<html>not json</html>");
      const tool = (text: string, isError = false): unknown => ({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }], isError } });
      if (req.headers.authorization !== `Bearer ${STAND_IN_AGENT_KEY}`) return send(200, tool(JSON.stringify({ error: "an agent key is required" }), true));
      try {
        const message = JSON.parse(raw) as { params?: { name?: string; arguments?: Record<string, unknown> } };
        if (message.params?.name !== "safepay_check_payment") return send(200, tool(JSON.stringify({ error: "unknown tool" }), true));
        send(200, tool(answer(message.params.arguments ?? {})));
      } catch {
        send(400, { error: "bad request" });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const address = server.address();
  const bound = typeof address === "object" && address ? address.port : port;
  return {
    url: `http://127.0.0.1:${bound}/mcp`,
    key,
    asked: () => asked,
    tamper: (how) => void (tamper = how),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
