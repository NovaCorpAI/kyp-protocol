/**
 * What becomes of an `allow` once its verdict has expired: paid, or never used.
 *
 * The day's budget reserves an amount the moment a payment is allowed. Without
 * this module the reservation stays for the rest of the day, paid or not. With
 * it, the evaluator remembers each allowance and, once the verdict has expired
 * and can no longer be used, looks on the ledger for the transfer that paid
 * it. Found: the amount stays counted. Not found: the amount goes back to the
 * day's budget.
 *
 * An allowance that has not expired always counts, and so does one the ledger
 * could not be asked about: every doubt is resolved on the owner's side.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { Address, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { SpendStore } from "./spending.ts";

/** One `allow` that used part of a day's budget. */
export interface Allowance {
  /** Hash of the `allow` verdict. */
  verdict: string;
  payer: string;
  payee: string;
  asset: string;
  /** Smallest units, as an integer written as a string. */
  amount: string;
  /** The UTC day whose budget it used. */
  day: string;
  issuedAt: string;
  expiresAt: string;
  /** Set once the ledger showed the transfer that paid it: that transfer's id, which no other allowance may claim. */
  transfer?: string;
}

/** Where allowances are kept. Calls are synchronous so that giving an amount back cannot happen twice. */
export interface AllowanceStore {
  list(): Allowance[];
  put(allowance: Allowance): void;
  /** Removes it and says whether it was there. */
  remove(verdict: string): boolean;
}

/**
 * Looks for the transfer that paid an allowance: from its payer to its payee,
 * for its amount, between the verdict's issue and its expiry. Returns that
 * transfer's id, or `undefined` when the ledger holds none that `claimed` does
 * not already list. It throws when the ledger could not be asked.
 */
export type SettlementProbe = (allowance: Allowance, claimed: ReadonlySet<string>) => Promise<string | undefined>;

export interface SettlementConfig {
  probe: SettlementProbe;
  allowances: AllowanceStore;
  /** Seconds after a verdict's expiry before its payment is looked for. Default 60: a transfer sent at the last moment has closed by then. */
  graceSeconds?: number;
}

/** Allowances in memory: for tests, and lost when the process ends. */
export function memoryAllowances(): AllowanceStore {
  const all = new Map<string, Allowance>();
  return {
    list: () => [...all.values()],
    put: (allowance) => void all.set(allowance.verdict, allowance),
    remove: (verdict) => all.delete(verdict),
  };
}

/** Allowances in one JSON file, read on every call. Those of earlier days are dropped when a new one is written. */
export function fileAllowances(path: string): AllowanceStore {
  const read = (): Allowance[] => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Allowance[]) : []);
  const write = (all: Allowance[]): void => {
    const next = `${path}.${process.pid}.tmp`;
    writeFileSync(next, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    renameSync(next, path);
  };
  return {
    list: read,
    put: (allowance) => write([...read().filter((a) => a.verdict !== allowance.verdict && a.day >= allowance.day), allowance]),
    remove: (verdict) => {
      const all = read();
      const kept = all.filter((a) => a.verdict !== verdict);
      if (kept.length === all.length) return false;
      write(kept);
      return true;
    },
  };
}

export interface Reconciled {
  settled: Allowance[];
  released: Allowance[];
  /** Allowances the ledger could not be asked about: they keep counting. */
  unknown: Allowance[];
}

/**
 * Settles the account of one payer and asset: every allowance whose verdict
 * expired more than the grace ago is looked for on the ledger, and the ones
 * nobody paid go back to today's budget. An allowance of an earlier day is
 * only forgotten: that day's budget is over.
 */
export async function reconcile(settlement: SettlementConfig, spending: SpendStore, payer: string, asset: string, today: string, now: number): Promise<Reconciled> {
  const grace = (settlement.graceSeconds ?? 60) * 1000;
  const out: Reconciled = { settled: [], released: [], unknown: [] };
  const due = settlement.allowances.list().filter((a) => a.payer === payer && a.asset === asset && a.transfer === undefined && Date.parse(a.expiresAt) + grace <= now);
  for (const allowance of due) {
    // Read again each time: a transfer claimed for the previous allowance cannot pay this one too.
    const claimed = new Set(settlement.allowances.list().flatMap((a) => (a.transfer !== undefined ? [a.transfer] : [])));
    let transfer: string | undefined;
    try {
      transfer = await settlement.probe(allowance, claimed);
    } catch {
      out.unknown.push(allowance);
      continue;
    }
    if (transfer !== undefined) {
      // Another request may have settled it while the ledger was being asked.
      if (settlement.allowances.list().some((a) => a.verdict === allowance.verdict && a.transfer === undefined)) {
        settlement.allowances.put({ ...allowance, transfer });
        out.settled.push(allowance);
      }
    } else if (settlement.allowances.remove(allowance.verdict)) {
      // Removing and giving back happen with nothing awaited in between: the amount returns once.
      if (allowance.day === today) spending.record(payer, asset, today, -BigInt(allowance.amount));
      out.released.push(allowance);
    }
  }
  return out;
}

const TRANSFER = xdr.ScVal.scvSymbol("transfer").toXDR("base64");
const tail = (id: string): string => id.slice(id.lastIndexOf(":") + 1);

/**
 * A probe that reads the transfer events of a Stellar token contract through
 * a Stellar RPC server. It serves the assets written as
 * `stellar:<network>/sep41:<contract>` and throws for any other.
 *
 * RPC servers keep events for a limited window (about a day on the public
 * ones). An allowance older than that window cannot be looked up: the probe
 * throws, and the allowance keeps counting.
 */
export function stellarSettlementProbe(options: { rpcUrl: string; allowHttp?: boolean }): SettlementProbe {
  const server = new rpc.Server(options.rpcUrl, { allowHttp: options.allowHttp ?? options.rpcUrl.startsWith("http://") });
  return async (allowance, claimed) => {
    const [, kind, contract] = /^stellar:[a-z]+\/([a-z0-9]+):([A-Z2-7]{56})$/.exec(allowance.asset) ?? [];
    if (kind !== "sep41" || contract === undefined) throw new Error(`the probe cannot look up ${allowance.asset}`);
    const from = new Address(tail(allowance.payer)).toScVal().toXDR("base64");
    const to = new Address(tail(allowance.payee)).toScVal().toXDR("base64");
    const issued = Date.parse(allowance.issuedAt);
    // Ledgers close every five to six seconds: counting four per ledger starts early enough.
    const health = await server.getHealth();
    const back = Math.ceil((Date.now() - issued) / 4000) + 20;
    const start = health.latestLedger - back;
    if (start < health.oldestLedger) throw new Error("the allowance is older than the events this RPC server keeps");
    // A Stellar asset contract adds a fourth topic, the asset's name; a plain SEP-41 token has three.
    const filters = [{ type: "contract" as const, contractIds: [contract], topics: [[TRANSFER, from, to, "*"], [TRANSFER, from, to]] }];
    const until = Date.parse(allowance.expiresAt) + 60_000;
    let page = await server.getEvents({ filters, startLedger: start, limit: 200 });
    for (let pages = 0; pages < 20; pages++) {
      for (const event of page.events) {
        const closed = Date.parse(event.ledgerClosedAt);
        if (closed < issued - 10_000 || closed > until || claimed.has(event.id)) continue;
        const value = scValToNative(event.value) as bigint | { amount?: bigint };
        const amount = typeof value === "bigint" ? value : value?.amount;
        if (amount !== undefined && amount.toString() === allowance.amount) return event.id;
      }
      if (page.events.length < 200) return undefined;
      page = await server.getEvents({ filters, cursor: page.cursor, limit: 200 });
    }
    throw new Error("too many transfers to read");
  };
}
