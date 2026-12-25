/**
 * What the evaluator has allowed so far today, for the daily budget of an
 * asset rule (`dailyBudget`, spec 4.3 `policy.limits`: per period limits).
 *
 * The tally is the sum of the `allow` verdicts this evaluator signed for one
 * payer and one asset on one UTC calendar day. It counts what was allowed, not
 * what settled: an allowed payment the agent never made still uses its part of
 * the day's budget. That errs on the side of the owner.
 *
 * The evaluator keeps this tally itself. Nothing on chain enforces it: the
 * smart account's policy contract enforces the cap of one payment.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/** Where the tally is kept. Calls are synchronous so that checking and reserving cannot interleave. */
export interface SpendStore {
  /** Smallest units allowed so far for that payer, asset and day. */
  spent(payer: string, asset: string, day: string): bigint;
  /** Adds to the tally. A negative amount returns a reservation that produced no verdict. */
  record(payer: string, asset: string, day: string, amount: bigint): void;
}

/** The UTC calendar day of an instant, as `YYYY-MM-DD`. */
export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const keyOf = (payer: string, asset: string, day: string): string => JSON.stringify([day, payer, asset]);

/** The tally in memory: for tests and for trying things. It starts again at zero when the process restarts. */
export function memorySpending(): SpendStore {
  const tally = new Map<string, bigint>();
  return {
    spent: (payer, asset, day) => tally.get(keyOf(payer, asset, day)) ?? 0n,
    record: (payer, asset, day, amount) => void tally.set(keyOf(payer, asset, day), (tally.get(keyOf(payer, asset, day)) ?? 0n) + amount),
  };
}

/**
 * The tally in one JSON file, read on every call, so that it survives a
 * restart. Days before the one being written are dropped: the file never grows
 * past one day of payers and assets.
 */
export function fileSpending(path: string): SpendStore {
  const read = (): Record<string, string> => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, string>) : {});
  return {
    spent: (payer, asset, day) => BigInt(read()[keyOf(payer, asset, day)] ?? "0"),
    record: (payer, asset, day, amount) => {
      const key = keyOf(payer, asset, day);
      const all = read();
      const kept = Object.fromEntries(Object.entries(all).filter(([k]) => (JSON.parse(k) as string[])[0]! >= day));
      kept[key] = String(BigInt(kept[key] ?? "0") + amount);
      const next = `${path}.${process.pid}.tmp`;
      writeFileSync(next, `${JSON.stringify(kept, null, 2)}\n`, { mode: 0o600 });
      renameSync(next, path);
    },
  };
}
