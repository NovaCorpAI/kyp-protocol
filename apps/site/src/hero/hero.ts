/**
 * The home page.
 *
 * The desk asks the hosted evaluator (`/api/probe`, Stellar testnet policy, no money moves)
 * for a signed verdict on one of three payments and verifies it here, in the visitor's
 * browser, with the verifier a wallet or a store would run. If the evaluator does not
 * answer, the desk says so and shows an illustration instead: it never presents an
 * illustration as a verdict.
 *
 * The bench under it hands the visitor one signed allow and lets them try to cheat with it:
 * edit it, pay something else, sign their own, present it late or twice. Every attempt goes
 * through the same `verifyVerdict` and prints the code it was refused with.
 */
import {
  hashBody,
  newVerdictId,
  publicKeyFromSeed,
  signVerdict,
  verifyVerdict,
  type PresentedPayment,
  type Verdict,
  type VerdictBody,
} from "../../../../packages/kyp/src/index.ts";

type Case = "allow" | "hold" | "block";
interface CaseText {
  payee: string;
  sub: string;
  result: string;
  amount: string;
  checks: [string, string][];
}
interface Text {
  labels: Record<string, string>;
  checks: Record<string, string>;
  live: string;
  offline: string;
  verified: string;
  allow: CaseText;
  hold: CaseText;
  block: CaseText;
  lab: {
    fetched: string;
    local: string;
    refused: string;
    accepted: string;
    acceptedBad: string;
    notJson: string;
    box: string;
    firstUse: string;
    holdUnreachable: string;
  };
}
interface Signed {
  verdict: Verdict;
  payment: PresentedPayment;
  key: string;
}

const data = JSON.parse(document.getElementById("kyp-demo")!.textContent!) as Text;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, still ? 0 : ms));
const short = (value: string): string => (value.length > 16 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value);

/** `units` with `decimals` implied decimals, as text with two places at least. No float is involved. */
function money(units: string, decimals: number): string {
  const text = units.padStart(decimals + 1, "0");
  const whole = text.slice(0, text.length - decimals);
  const fraction = text.slice(text.length - decimals).replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${fraction}`;
}

/** One signed verdict from the hosted evaluator, or undefined when it does not answer in time. */
async function ask(name: Case): Promise<Signed | undefined> {
  try {
    const response = await fetch("/api/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: "verdict", case: name }),
      signal: AbortSignal.timeout(9000),
    });
    if (!response.ok) return undefined;
    const answer = (await response.json()) as { verdict?: Verdict; payment?: PresentedPayment; key?: unknown };
    if (!answer.verdict || !answer.payment || typeof answer.key !== "string") return undefined;
    return { verdict: answer.verdict, payment: answer.payment, key: answer.key };
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- the desk

const desk = document.getElementById("desk")!;
const coin = document.getElementById("coin")!;
const stamp = document.getElementById("stamp")!;
const checks = document.getElementById("checks")!;
const result = document.getElementById("result")!;
const hash = document.getElementById("hash")!;
const source = document.getElementById("source")!;
const go = document.getElementById("go") as HTMLButtonElement;
const tabs = Array.from(desk.querySelectorAll<HTMLButtonElement>(".picker button"));
let current: Case = "allow";
let run = 0;

// Banknote-style background lines.
const waves = document.getElementById("waves");
if (waves) {
  let paths = "";
  for (let i = 0; i < 26; i++) {
    let d = "";
    for (let x = 0; x <= 1200; x += 20) {
      const y = 40 + i * 18 + Math.sin(x / 95 + i * 0.42) * 22 + Math.sin(x / 37 + i) * 5;
      d += `${x === 0 ? "M" : "L"}${x} ${y.toFixed(1)}`;
    }
    paths += `<path d="${d}"/>`;
  }
  waves.innerHTML = paths;
}

function reset(name: Case): void {
  const s = data[name];
  document.getElementById("f-payee")!.textContent = s.payee;
  document.getElementById("f-amount")!.textContent = s.amount;
  document.getElementById("f-key")!.textContent = "…";
  checks.replaceChildren();
  desk.dataset.outcome = "idle";
  stamp.classList.remove("down");
  result.textContent = "";
  hash.textContent = "…";
  source.textContent = "";
  coin.setAttribute("cx", "14");
  coin.setAttribute("cy", "75");
}

function checkRow(type: string, outcome: string, code?: string): HTMLLIElement {
  const li = document.createElement("li");
  const label = document.createElement("span");
  label.textContent = data.checks[type] ?? type;
  const mark = document.createElement("b");
  mark.textContent = `${data.labels[outcome] ?? outcome}${code ? ` · ${code}` : ""}`;
  li.dataset.r = outcome === "flag" ? "review" : outcome;
  li.append(label, mark);
  return li;
}

function travel(path: SVGPathElement, from: number, to: number, ms: number): Promise<void> {
  const length = path.getTotalLength();
  return new Promise((done) => {
    if (still) ms = 0;
    const start = performance.now();
    const step = (now: number): void => {
      const t = ms === 0 ? 1 : Math.min(1, (now - start) / ms);
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const p = path.getPointAtLength(length * (from + (to - from) * eased));
      coin.setAttribute("cx", String(p.x));
      coin.setAttribute("cy", String(p.y));
      if (t < 1) requestAnimationFrame(step);
      else done();
    };
    requestAnimationFrame(step);
  });
}

async function play(name: Case): Promise<void> {
  const mine = ++run;
  const stale = (): boolean => mine !== run;
  reset(name);
  go.disabled = true;
  const s = data[name];
  const path = document.getElementById(`p-${name}`) as unknown as SVGPathElement;
  const gateAt = 136 / path.getTotalLength();

  desk.dataset.outcome = "thinking";
  const [signed] = await Promise.all([ask(name), travel(path, 0, gateAt, 700)]);
  if (stale()) return;

  // What the evaluator actually signed, or the illustration when it did not answer.
  const real = signed !== undefined && signed.verdict.body.decision === name ? signed : undefined;
  const rows: [string, string, string | undefined][] = real
    ? real.verdict.body.checks.map((c) => [c.type, c.result, c.code])
    : s.checks.map(([type, outcome]) => [type, outcome, undefined]);
  if (real) {
    const { body } = real.verdict;
    document.getElementById("f-payee")!.textContent = `${s.payee} · ${short(body.payee.account.split(":").pop() ?? "")}`;
    document.getElementById("f-amount")!.textContent = `${money(body.amount.value, body.amount.decimals)} USDC`;
    document.getElementById("f-key")!.textContent = short(real.key);
  }
  for (const [type, outcome, code] of rows) {
    await wait(380);
    if (stale()) return;
    checks.append(checkRow(type, outcome, code));
  }
  await wait(300);
  if (stale()) return;
  document.getElementById("stamp-word")!.textContent = name;
  document.getElementById("stamp-sub")!.textContent = s.sub;
  desk.dataset.outcome = name;
  stamp.classList.add("down");

  let answer = "";
  if (real) {
    hash.textContent = `${real.verdict.hash.slice(0, 32)}…`;
    const started = performance.now();
    const checked = await verifyVerdict(real.verdict, { trustedKeys: [real.key], payment: real.payment });
    const ms = (performance.now() - started).toFixed(1);
    answer = data.verified.replace("{answer}", checked.ok ? `ok, ${checked.decision}` : checked.error.code).replace("{ms}", ms);
    if (name === "allow") lab.offer(real);
  }
  if (stale()) return;
  // A blocked payment stops at the gate: nothing travels on.
  if (name !== "block") await travel(path, gateAt, 1, 800);
  if (stale()) return;
  result.textContent = real ? `${s.result} ${answer}` : s.result;
  source.textContent = real ? data.live : data.offline;
  source.dataset.kind = real ? "live" : "offline";
  go.disabled = false;
}

// ---------------------------------------------------------------- the bench

const lab = (() => {
  const box = document.getElementById("lab-json") as HTMLTextAreaElement | null;
  const log = document.getElementById("lab-log");
  const moves = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-move]"));
  const verifyButton = document.getElementById("lab-verify") as HTMLButtonElement | null;
  const resetButton = document.getElementById("lab-reset") as HTMLButtonElement | null;
  let pristine: Signed | undefined;
  /** The seed of the verdict in hand when it was signed here: only then can this page sign a hold of its own. */
  let localSeed: Uint8Array | undefined;

  function print(ok: boolean, what: string, got: string): void {
    if (!log) return;
    const line = document.createElement("div");
    line.className = `line ${ok ? "ok" : "bad"}`;
    const time = document.createElement("time");
    time.textContent = new Date().toLocaleTimeString("en-GB", { hour12: false });
    const mark = document.createElement("b");
    mark.textContent = ok ? "✓" : "✗";
    const q = document.createElement("span");
    q.className = "q";
    q.textContent = what;
    const a = document.createElement("span");
    a.className = "a";
    a.textContent = got;
    line.append(time, mark, q, a);
    log.append(line);
    log.scrollTop = log.scrollHeight;
  }

  const show = (verdict: unknown): void => {
    if (box) box.value = JSON.stringify(verdict, null, 2);
  };

  /** Signs an allow here, with a key made for this page: used when the hosted evaluator does not answer. */
  async function signHere(): Promise<Signed> {
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const key = await publicKeyFromSeed(seed);
    const network = "stellar:testnet";
    const payment: PresentedPayment = {
      payer: `${network}:GCYG65J7TST53JQQQH6RYG4NKFYALLS3CR5DKMO2MQVECXDT4YMCA7IJ`,
      payee: `${network}:GDQ6OAYCKEAFLFKGWI45PC4Q6HPNFCZBZLIZYTELC3BHQ3WSB6RQEMJT`,
      amount: { value: "10000000", asset: `${network}/asset:USDC-GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`, decimals: 7 },
      rail: { protocol: "x402", network },
    };
    const now = Date.now();
    const body: VerdictBody = {
      v: "kyp-verdict-0",
      id: newVerdictId(),
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 300_000).toISOString(),
      decision: "allow",
      level: 0,
      checks: [
        { type: "policy.limits", result: "pass" },
        { type: "policy.payee", result: "pass" },
      ],
      evaluator: { id: "urn:kyp:evaluator:this-browser", alg: "ed25519", key },
      payer: payment.payer,
      payee: { account: payment.payee },
      amount: payment.amount,
      rail: payment.rail,
      policyHash: await hashBody({ note: "a policy made up in this browser" }),
    };
    localSeed = seed;
    return { verdict: await signVerdict(body, seed), payment, key };
  }

  async function ensure(): Promise<Signed> {
    if (pristine) return pristine;
    const fetched = await ask("allow");
    localSeed = undefined;
    pristine = fetched ?? (await signHere());
    print(true, data.lab.firstUse, fetched ? data.lab.fetched : data.lab.local);
    show(pristine.verdict);
    return pristine;
  }

  /** Runs the verifier and prints the answer. `wantRefused` says which outcome is the right one for this attempt. */
  async function attempt(what: string, verdict: unknown, options: Parameters<typeof verifyVerdict>[1], wantRefused: boolean): Promise<void> {
    const started = performance.now();
    const checked = await verifyVerdict(verdict as Verdict, options);
    const ms = (performance.now() - started).toFixed(1);
    if (checked.ok) print(!wantRefused, what, `${wantRefused ? data.lab.acceptedBad : data.lab.accepted}: ${checked.decision} (${ms} ms)`);
    else print(wantRefused, what, `${data.lab.refused} ${checked.error.code}: ${checked.error.message} (${ms} ms)`);
  }

  const clone = (verdict: Verdict): Verdict => JSON.parse(JSON.stringify(verdict)) as Verdict;
  const times = (value: string, by: bigint): string => (BigInt(value) * by).toString();

  const MOVES: Record<string, (base: Signed, what: string) => Promise<void>> = {
    // The amount inside the signed body is raised: the hash no longer matches the body.
    amount: async (base, what) => {
      const edited = clone(base.verdict);
      edited.body.amount.value = times(edited.body.amount.value, 10n);
      show(edited);
      await attempt(what, edited, { trustedKeys: [base.key], payment: { ...base.payment, amount: edited.body.amount } }, true);
    },
    // The verdict is left alone and a bigger payment is presented with it.
    more: async (base, what) => {
      show(base.verdict);
      const amount = { ...base.payment.amount, value: times(base.payment.amount.value, 4n) };
      await attempt(what, base.verdict, { trustedKeys: [base.key], payment: { ...base.payment, amount } }, true);
    },
    // The same amount, sent to another account.
    redirect: async (base, what) => {
      show(base.verdict);
      const payee = `${base.payment.rail.network}:GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR`;
      await attempt(what, base.verdict, { trustedKeys: [base.key], payment: { ...base.payment, payee } }, true);
    },
    // The body is edited and its hash computed again, so step 1 passes: the signature is over the old hash.
    rehash: async (base, what) => {
      const edited = clone(base.verdict);
      edited.body.amount.value = times(edited.body.amount.value, 10n);
      edited.hash = await hashBody(edited.body);
      show(edited);
      await attempt(what, edited, { trustedKeys: [base.key], payment: { ...base.payment, amount: edited.body.amount } }, true);
    },
    // A verdict that is valid in every way, signed by a key the relying party never trusted.
    own: async (base, what) => {
      const seed = crypto.getRandomValues(new Uint8Array(32));
      const body = clone(base.verdict).body;
      body.id = newVerdictId();
      body.amount.value = times(body.amount.value, 10n);
      body.evaluator = { ...body.evaluator, key: await publicKeyFromSeed(seed) };
      const forged = await signVerdict(body, seed);
      show(forged);
      await attempt(what, forged, { trustedKeys: [base.key], payment: { ...base.payment, amount: body.amount } }, true);
    },
    // The honest verdict, ten minutes after it expired.
    late: async (base, what) => {
      show(base.verdict);
      const now = new Date(Date.parse(base.verdict.body.expiresAt) + 600_000);
      await attempt(what, base.verdict, { trustedKeys: [base.key], payment: base.payment, now }, true);
    },
    // The honest verdict, presented again after the store recorded that it settled.
    twice: async (base, what) => {
      show(base.verdict);
      await attempt(what, base.verdict, { trustedKeys: [base.key], payment: base.payment, hasSettled: () => true }, true);
    },
    // A hold is a signed answer too, and it does not let the payment through.
    hold: async (base, what) => {
      let held: Signed | undefined;
      if (localSeed) {
        const body = clone(base.verdict).body;
        body.id = newVerdictId();
        body.decision = "hold";
        body.checks = [
          { type: "policy.limits", result: "flag", code: "ABOVE_REVIEW_THRESHOLD" },
          { type: "policy.payee", result: "pass" },
        ];
        body.hold = { route: "human", ref: `review-${newVerdictId()}` };
        held = { verdict: await signVerdict(body, localSeed), payment: base.payment, key: base.key };
      } else {
        held = await ask("hold");
      }
      if (!held) return print(false, what, data.lab.holdUnreachable);
      show(held.verdict);
      await attempt(what, held.verdict, { trustedKeys: [held.key], payment: held.payment }, true);
    },
    // The control: untouched, on time, for the payment it was given for.
    honest: async (base, what) => {
      show(base.verdict);
      await attempt(what, base.verdict, { trustedKeys: [base.key], payment: base.payment }, false);
    },
  };

  const busy = (on: boolean): void => {
    for (const button of [...moves, verifyButton, resetButton]) if (button) button.disabled = on;
  };

  for (const button of moves) {
    button.addEventListener("click", () => {
      void (async () => {
        busy(true);
        try {
          const move = MOVES[button.dataset.move ?? ""];
          if (move) await move(await ensure(), button.textContent ?? "");
        } finally {
          busy(false);
        }
      })();
    });
  }

  verifyButton?.addEventListener("click", () => {
    void (async () => {
      busy(true);
      try {
        const base = await ensure();
        let parsed: unknown;
        try {
          parsed = JSON.parse(box?.value ?? "");
        } catch {
          return print(false, data.lab.box, data.lab.notJson);
        }
        // Whatever is in the box is judged against the payment the verdict was given for.
        const same = JSON.stringify(parsed) === JSON.stringify(base.verdict);
        await attempt(data.lab.box, parsed, { trustedKeys: [base.key], payment: base.payment }, !same);
      } finally {
        busy(false);
      }
    })();
  });

  resetButton?.addEventListener("click", () => {
    void (async () => {
      busy(true);
      try {
        pristine = undefined;
        log?.replaceChildren();
        await ensure();
      } finally {
        busy(false);
      }
    })();
  });

  return {
    /** The desk hands over the allow it just showed, so the bench starts from the same verdict. */
    offer(signed: Signed): void {
      if (pristine || !box) return;
      pristine = signed;
      localSeed = undefined;
      show(signed.verdict);
    },
  };
})();

tabs.forEach((tab) =>
  tab.addEventListener("click", () => {
    current = tab.dataset.s as Case;
    tabs.forEach((t) => t.setAttribute("aria-pressed", String(t === tab)));
    void play(current);
  }),
);
go.addEventListener("click", () => void play(current));

reset(current);
setTimeout(() => void play(current), still ? 0 : 600);
