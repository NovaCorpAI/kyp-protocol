/**
 * Timestamps as the specification writes them (4.1): `YYYY-MM-DDThh:mm:ssZ`
 * with an optional fraction of one to nine digits. They are compared as
 * written, to the nanosecond, so a `Date` (milliseconds) is not enough.
 */
const RFC3339_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;

const NANOS_PER_MS = 1_000_000n;

/** Nanoseconds since the Unix epoch, or `undefined` when the text is not a timestamp of 4.1. */
export function nanosOf(value: unknown): bigint | undefined {
  if (typeof value !== "string") return undefined;
  const m = RFC3339_UTC.exec(value);
  if (!m) return undefined;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  // Year 0000 is outside what common date libraries can hold; 4.1 starts at 0001.
  if (year < 1 || hour > 23 || minute > 59 || second > 59) return undefined;
  const date = new Date(0);
  // setUTCFullYear, not Date.UTC: the latter reads years 0 to 99 as 1900 to 1999.
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  // A date that does not exist (02-30, month 13) rolls over: it is not a timestamp.
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return BigInt(date.getTime()) * NANOS_PER_MS + BigInt((m[7] ?? "").padEnd(9, "0"));
}

/** The verifier's clock, in the same unit. */
export const nanosOfDate = (date: Date): bigint => BigInt(date.getTime()) * NANOS_PER_MS;

export const secondsToNanos = (seconds: number): bigint => BigInt(Math.round(seconds * 1000)) * NANOS_PER_MS;
