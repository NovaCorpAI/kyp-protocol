/**
 * A request limit per client address, so one client cannot keep the evaluator
 * busy for everyone else.
 *
 * Each client may send `perMinute` requests in a burst and then one every
 * `60 / perMinute` seconds. One number is kept per client: the moment its
 * allowance would be whole again. Times are whole microseconds, so the
 * arithmetic is exact.
 *
 * The client is the address of the connection. Behind a reverse proxy every
 * request comes from the proxy: limit there, and turn this one off.
 */

/** What `take` answers: allowed, or how many whole seconds to wait before the next try. */
export type Taken = { allowed: true } | { allowed: false; retryAfterSeconds: number; first: boolean };

export interface RateLimiter {
  /** Counts one request of `client` at `nowMs` (milliseconds, `Date.now()` by default). */
  take(client: string, nowMs?: number): Taken;
  /** How many clients are remembered right now. */
  readonly clients: number;
}

export class LimitError extends Error {
  readonly code = "LIMIT_INVALID";
  readonly hint: string;
  constructor(message: string, hint: string) {
    super(message);
    this.name = "LimitError";
    this.hint = hint;
  }
}

/** The most requests per minute this limiter takes: above it the interval would be under a microsecond. */
export const MAX_PER_MINUTE = 60_000_000;
/** How many clients are remembered when nothing else is said. */
export const DEFAULT_MAX_CLIENTS = 10_000;
/** Requests per minute and client when `KYP_RATE_LIMIT` is not set. */
export const DEFAULT_PER_MINUTE = 600;

const MINUTE_US = 60_000_000;

interface Entry {
  /** Microseconds: when this client's allowance is whole again. */
  full: number;
  /** Whether its last request was refused, so that a refusal is reported once and not on every request. */
  refusing: boolean;
}

/**
 * Reads the `KYP_RATE_LIMIT` setting: whole requests per minute and client,
 * `0` for no limit, nothing for the default.
 */
export function parseRateLimit(text: string | undefined): number {
  if (text === undefined) return DEFAULT_PER_MINUTE;
  if (!/^(0|[1-9]\d{0,7})$/.test(text) || Number(text) > MAX_PER_MINUTE) {
    throw new LimitError("KYP_RATE_LIMIT must be a whole number of requests per minute", `between 1 and ${MAX_PER_MINUTE}, or 0 for no limit; for example 600`);
  }
  return Number(text);
}

/**
 * A limiter of `perMinute` requests per client. It remembers at most
 * `maxClients` clients: when full it forgets the ones that are idle, and then
 * the one it has known longest.
 */
export function rateLimiter(perMinute: number, options: { maxClients?: number } = {}): RateLimiter {
  const maxClients = options.maxClients ?? DEFAULT_MAX_CLIENTS;
  if (!Number.isInteger(perMinute) || perMinute < 1 || perMinute > MAX_PER_MINUTE) {
    throw new LimitError("the limit must be a whole number of requests per minute", `between 1 and ${MAX_PER_MINUTE}`);
  }
  if (!Number.isInteger(maxClients) || maxClients < 1) throw new LimitError("maxClients must be a whole number of clients", "at least 1");
  // Rounded up: a client never gets more than `perMinute` in a minute after its burst.
  const interval = Math.ceil(MINUTE_US / perMinute);
  const burst = interval * perMinute;
  const entries = new Map<string, Entry>();

  const makeRoom = (now: number): void => {
    for (const [client, entry] of entries) if (entry.full <= now) entries.delete(client);
    while (entries.size >= maxClients) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
  };

  return {
    take(client, nowMs = Date.now()) {
      const now = Math.trunc(nowMs) * 1000;
      let entry = entries.get(client);
      if (!entry) {
        if (entries.size >= maxClients) makeRoom(now);
        entry = { full: now, refusing: false };
        entries.set(client, entry);
      }
      const next = Math.max(entry.full, now) + interval;
      const over = next - now - burst;
      if (over > 0) {
        const first = !entry.refusing;
        entry.refusing = true;
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(over / 1_000_000)), first };
      }
      entry.full = next;
      entry.refusing = false;
      return { allowed: true };
    },
    get clients() {
      return entries.size;
    },
  };
}
