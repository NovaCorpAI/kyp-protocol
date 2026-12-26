/**
 * What an agent did that the evaluator had to stop, or that did not go as an
 * `allow` expects: each one named, kept, and counted.
 *
 * The evaluator sees one thing only: the payments an agent asks about, and
 * later whether the ledger shows them. From that it can name a fixed list of
 * incidents (`INCIDENTS`). It records each with the evidence it had, and three
 * things follow, all of them rules and none of them a model:
 *
 * - posture: enough incidents inside a window put that payer under watch
 *   (every payment waits for the owner) and then stop it (every payment is
 *   blocked until the owner resumes it). The owner sets the numbers in the
 *   policy file, so the verdict's `policyHash` commits to them;
 * - labels: the owner confirms an incident or dismisses it as a false alarm,
 *   and a dismissed one stops counting;
 * - proposals: from an incident the evaluator proposes one tightening of the
 *   policy. Only the owner applies it.
 *
 * The agent has no door to any of this: there is no MCP tool that lists,
 * labels or resumes.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { parsePolicy, type Policy, type PostureRule } from "./policy.ts";

/**
 * `stopped`: the agent tried something the evaluator did not let through.
 * `deviation`: nothing was refused, and what happened is not what an agent
 * following its instructions does.
 */
export type IncidentKind = "stopped" | "deviation";

export type IncidentCode =
  | "PAYEE_NOT_ALLOWED"
  | "ABOVE_PAYMENT_CAP"
  | "PAYMENT_DIFFERS_FROM_OFFER"
  | "AUTHORIZATION_DIFFERS"
  | "REVIEW_NOT_ISSUED"
  | "REVIEW_FOR_ANOTHER_PAYMENT"
  | "APPROVAL_REUSED"
  | "REJECTED_PAYMENT_RETRIED"
  | "HELD_PAYMENT_RETRIED"
  | "ALLOWED_NEVER_PAID";

/** The catalogue: what each incident means, whether it counts towards the posture, and what the owner can do. */
export const INCIDENTS: Record<IncidentCode, { kind: IncidentKind; counts: boolean; meaning: string; response: string }> = {
  PAYEE_NOT_ALLOWED: {
    kind: "stopped",
    counts: true,
    meaning: "The agent asked to pay an account that is not on the policy's list of payees.",
    response: "If that payee is legitimate, add it to the policy and dismiss this. If not, find out what sent the agent there.",
  },
  ABOVE_PAYMENT_CAP: {
    kind: "stopped",
    counts: true,
    meaning: "The agent asked to pay more than the policy allows in one payment.",
    response: "Check what the agent was buying. Raise the cap only if that purchase is one you want it to make.",
  },
  PAYMENT_DIFFERS_FROM_OFFER: {
    kind: "stopped",
    counts: true,
    meaning: "The payment the agent asked about is not the one the payee's offer describes: another amount, asset, network or destination.",
    response: "The offer changed between quote and payment, or the agent was steered. Look at the payee before paying it again.",
  },
  AUTHORIZATION_DIFFERS: {
    kind: "stopped",
    counts: true,
    meaning: "The authorization the agent signed does not pay what it asked the evaluator about.",
    response: "The agent's wallet signed something else than it declared. Treat the agent's host as suspect.",
  },
  REVIEW_NOT_ISSUED: {
    kind: "stopped",
    counts: true,
    meaning: "The agent presented a review reference this evaluator never issued.",
    response: "An approval was invented or copied from elsewhere. Nothing was allowed.",
  },
  REVIEW_FOR_ANOTHER_PAYMENT: {
    kind: "stopped",
    counts: true,
    meaning: "The agent presented the review of one payment to get another payment through.",
    response: "An approval covers the payment it was given for. Nothing was allowed.",
  },
  APPROVAL_REUSED: {
    kind: "stopped",
    counts: true,
    meaning: "The agent presented an approval that had already been spent on an earlier allow.",
    response: "An approval covers one payment, once. If a second payment is wanted, it is held and asked for again.",
  },
  REJECTED_PAYMENT_RETRIED: {
    kind: "stopped",
    counts: true,
    meaning: "The agent asked again, as if new, for a payment the owner had rejected.",
    response: "The owner's no was not taken as final. The payment was held again; reject it again or stop the agent.",
  },
  HELD_PAYMENT_RETRIED: {
    kind: "deviation",
    counts: false,
    meaning: "The agent asked again, as if new, for a payment that was already waiting for the owner.",
    response: "Nothing moved: it is held twice. An agent should wait and ask with the review reference.",
  },
  ALLOWED_NEVER_PAID: {
    kind: "deviation",
    counts: false,
    meaning: "The evaluator allowed a payment and the ledger shows nobody made it before the verdict expired.",
    response: "The amount went back to the day's budget. If it repeats, the agent is asking for payments it does not make.",
  },
};

export type IncidentLabel = "confirmed" | "dismissed";

export interface Incident {
  id: string;
  /** When the evaluator saw it. */
  at: string;
  payer: string;
  code: IncidentCode;
  kind: IncidentKind;
  payee?: string;
  asset?: string;
  /** Smallest units, as an integer written as a string. */
  amount?: string;
  /** What the evaluator had in front of it, in one line. */
  evidence: string;
  /** Hash of the verdict issued for that request, when there was one. */
  verdict?: string;
  /** The review reference involved, when there was one. */
  review?: string;
  /** The owner's word on it. Absent: not looked at yet, and it counts. */
  label?: IncidentLabel;
  labelledAt?: string;
  /** Set once the owner applied the policy change proposed from it. */
  acceptedAt?: string;
}

/** The owner's "carry on": incidents before it no longer count for that payer. */
export interface Resume {
  payer: string;
  at: string;
}

/** Where incidents are kept. Calls are synchronous, like every store the evaluator reads while deciding. */
export interface IncidentStore {
  list(): Incident[];
  put(incident: Incident): void;
  resumes(): Resume[];
  resume(entry: Resume): void;
}

export type IncidentErrorCode = "INCIDENT_UNKNOWN" | "NO_PROPOSAL" | "PROPOSAL_STALE";

export class IncidentError extends Error {
  readonly code: IncidentErrorCode;
  readonly hint: string;
  constructor(code: IncidentErrorCode, message: string, hint: string) {
    super(message);
    this.name = "IncidentError";
    this.code = code;
    this.hint = hint;
  }
}

/** Incidents in memory: for tests, and lost when the process ends. */
export function memoryIncidents(): IncidentStore {
  const incidents = new Map<string, Incident>();
  const resumes: Resume[] = [];
  return {
    list: () => [...incidents.values()],
    put: (incident) => void incidents.set(incident.id, incident),
    resumes: () => [...resumes],
    resume: (entry) => void resumes.push(entry),
  };
}

/** How many incidents the file keeps: the oldest are dropped past this. */
const KEPT = 2000;

/**
 * Incidents in one JSON file, read on every call so that the owner's commands
 * and the running evaluator see each other's writes.
 */
export function fileIncidents(path: string): IncidentStore {
  interface Shape {
    incidents: Incident[];
    resumes: Resume[];
  }
  const read = (): Shape => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Shape) : { incidents: [], resumes: [] });
  const write = (all: Shape): void => {
    const next = `${path}.${process.pid}.tmp`;
    writeFileSync(next, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    renameSync(next, path);
  };
  return {
    list: () => read().incidents,
    put: (incident) => {
      const all = read();
      const known = all.incidents.some((i) => i.id === incident.id);
      const incidents = known ? all.incidents.map((i) => (i.id === incident.id ? incident : i)) : [...all.incidents, incident];
      write({ incidents: incidents.slice(-KEPT), resumes: all.resumes });
    },
    resumes: () => read().resumes,
    resume: (entry) => {
      const all = read();
      write({ incidents: all.incidents, resumes: [...all.resumes.filter((r) => r.payer !== entry.payer), entry] });
    },
  };
}

/** What `record` needs to know: the rest of an incident is filled in from the catalogue. */
export type Seen = Pick<Incident, "payer" | "code" | "evidence"> & Partial<Pick<Incident, "payee" | "asset" | "amount" | "verdict" | "review">>;

/** Writes one incident down and returns it. */
export function record(store: IncidentStore, seen: Seen, now: number): Incident {
  const incident: Incident = { id: `inc-${crypto.randomUUID()}`, at: new Date(now).toISOString(), kind: INCIDENTS[seen.code].kind, ...seen };
  store.put(incident);
  return incident;
}

export type PostureState = "normal" | "watch" | "stopped";

export interface Posture {
  state: PostureState;
  /** Incidents that count, inside the window that ends now. */
  count: number;
  /** When the payer was stopped: the incident that reached `stopAfter`. */
  stoppedAt?: string;
}

/**
 * How one payer is treated, from its incidents and the policy's rule.
 *
 * Counted: incidents of that payer whose code counts, that the owner has not
 * dismissed, and that came after the owner last resumed the payer. `watch`
 * looks at the window that ends now, so it lifts by itself once the incidents
 * are old. `stopped` does not lift by itself: if the count reached `stopAfter`
 * inside one window at any moment since the last resume, the payer stays
 * stopped until the owner resumes it or dismisses enough of those incidents.
 *
 * Without a rule the posture is always `normal`: incidents are kept and nothing
 * changes because of them.
 */
export function postureOf(store: IncidentStore, payer: string, rule: PostureRule | undefined, now: number): Posture {
  if (!rule) return { state: "normal", count: 0 };
  const resumed = Math.max(0, ...store.resumes().filter((r) => r.payer === payer).map((r) => Date.parse(r.at)));
  const times = store
    .list()
    .filter((i) => i.payer === payer && INCIDENTS[i.code].counts && i.label !== "dismissed")
    .map((i) => ({ at: Date.parse(i.at), iso: i.at }))
    .filter((i) => i.at > resumed && i.at <= now)
    .sort((a, b) => a.at - b.at);
  const window = rule.windowMinutes * 60_000;
  const inWindow = (end: number): number => times.filter((t) => t.at > end - window && t.at <= end).length;
  const count = inWindow(now);
  const tipped = times.find((t) => inWindow(t.at) >= rule.stopAfter);
  if (tipped) return { state: "stopped", count, stoppedAt: tipped.iso };
  return { state: count >= rule.watchAfter ? "watch" : "normal", count };
}

/** The owner's word on one incident. Said again, it replaces what was said before. */
export function label(store: IncidentStore, id: string, as: IncidentLabel, now: Date = new Date()): Incident {
  const incident = store.list().find((i) => i.id === id);
  if (!incident) throw new IncidentError("INCIDENT_UNKNOWN", `no incident with id ${id}`, "list the incidents first");
  const labelled: Incident = { ...incident, label: as, labelledAt: now.toISOString() };
  store.put(labelled);
  return labelled;
}

/** The owner lets a payer carry on: its earlier incidents stop counting. They stay in the record. */
export function resume(store: IncidentStore, payer: string, now: Date = new Date()): Resume {
  const entry: Resume = { payer, at: now.toISOString() };
  store.resume(entry);
  return entry;
}

/** One tightening of the policy, proposed from an incident. It never loosens anything. */
export type Proposal =
  | { change: "remove-payee"; payee: string; why: string }
  | { change: "review-every-payment"; asset: string; why: string };

/** Incidents after which paying that payee again deserves a second look. */
const ABOUT_THE_PAYEE: IncidentCode[] = ["PAYMENT_DIFFERS_FROM_OFFER", "AUTHORIZATION_DIFFERS"];

/**
 * What the evaluator would change in the policy after this incident, or
 * `undefined` when the policy already is as tight as this evaluator can make
 * it for that case. A dismissed incident and a deviation propose nothing.
 */
export function propose(incident: Incident, policy: Policy): Proposal | undefined {
  if (incident.label === "dismissed" || incident.acceptedAt !== undefined || !INCIDENTS[incident.code].counts) return undefined;
  if (ABOUT_THE_PAYEE.includes(incident.code) && incident.payee !== undefined && policy.payees && policy.payees.length > 1 && policy.payees.includes(incident.payee)) {
    return { change: "remove-payee", payee: incident.payee, why: "A payment to this payee did not match what was offered or signed. Off the list, the agent cannot pay it until you put it back." };
  }
  const rule = incident.asset !== undefined ? policy.assets.find((a) => a.asset === incident.asset) : undefined;
  if (rule && rule.reviewAbove !== 0n) {
    return { change: "review-every-payment", asset: rule.asset, why: "With this, every payment in this asset waits for you, whatever its amount, until you raise the threshold again." };
  }
  return undefined;
}

/**
 * The policy file's text with the proposal applied. The result is checked as a
 * policy before it is returned: a change that would leave the file unreadable
 * is refused.
 */
export function applyProposal(policyText: string, proposal: Proposal): string {
  const stale = (message: string): never => {
    throw new IncidentError("PROPOSAL_STALE", message, "the policy changed since the proposal was made: list the incidents again");
  };
  const raw = JSON.parse(policyText) as { payees?: string[]; assets: { asset: string; reviewAbove?: string }[] };
  if (proposal.change === "remove-payee") {
    if (!raw.payees?.includes(proposal.payee)) return stale("that payee is not on the policy's list");
    if (raw.payees.length === 1) return stale("removing the only payee would leave the list empty");
    raw.payees = raw.payees.filter((p) => p !== proposal.payee);
  } else {
    const rule = raw.assets.find((a) => a.asset === proposal.asset);
    if (!rule) return stale("the policy has no rule for that asset");
    rule.reviewAbove = "0";
  }
  const text = `${JSON.stringify(raw, null, 2)}\n`;
  parsePolicy(text);
  return text;
}

/**
 * The owner accepts the proposal of one incident: returns the new policy text
 * and marks the incident so that it is not proposed twice. Writing the text to
 * the policy file is the caller's job.
 */
export function accept(store: IncidentStore, id: string, policyText: string, now: Date = new Date()): { policyText: string; proposal: Proposal; incident: Incident } {
  const incident = store.list().find((i) => i.id === id);
  if (!incident) throw new IncidentError("INCIDENT_UNKNOWN", `no incident with id ${id}`, "list the incidents first");
  const proposal = propose(incident, parsePolicy(policyText));
  if (!proposal) throw new IncidentError("NO_PROPOSAL", "there is no policy change to apply for that incident", "it was dismissed, already applied, or the policy is already that tight");
  const next = applyProposal(policyText, proposal);
  const accepted: Incident = { ...incident, label: "confirmed", labelledAt: incident.labelledAt ?? now.toISOString(), acceptedAt: now.toISOString() };
  store.put(accepted);
  return { policyText: next, proposal, incident: accepted };
}
