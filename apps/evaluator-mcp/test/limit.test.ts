import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_MAX_CLIENTS, DEFAULT_PER_MINUTE, LimitError, MAX_PER_MINUTE, parseRateLimit, rateLimiter } from "../src/limit.ts";

const T0 = 1_800_000_000_000;
/** Sends `count` requests of one client at the same instant and counts the allowed ones. */
const burst = (limiter: ReturnType<typeof rateLimiter>, client: string, count: number, at = T0): number => {
  let allowed = 0;
  for (let i = 0; i < count; i++) if (limiter.take(client, at).allowed) allowed++;
  return allowed;
};

describe("parseRateLimit", () => {
  it("is the default when nothing is set", () => {
    expect(parseRateLimit(undefined)).toBe(DEFAULT_PER_MINUTE);
    expect(DEFAULT_PER_MINUTE).toBe(600);
  });

  it.each([
    ["0", 0],
    ["1", 1],
    ["60", 60],
    ["600", 600],
    ["12000", 12000],
    [String(MAX_PER_MINUTE), MAX_PER_MINUTE],
  ])("reads %s", (text, expected) => {
    expect(parseRateLimit(text)).toBe(expected);
  });

  it.each([
    [""],
    [" "],
    ["-1"],
    ["+5"],
    ["1.5"],
    ["1e3"],
    ["0x10"],
    ["007"],
    ["00"],
    ["60 "],
    [" 60"],
    ["sixty"],
    ["60/min"],
    ["Infinity"],
    ["NaN"],
    ["unlimited"],
    [String(MAX_PER_MINUTE + 1)],
    ["999999999"],
    ["1".repeat(40)],
  ])("refuses %j with a typed error", (text) => {
    let thrown: unknown;
    try {
      parseRateLimit(text);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(LimitError);
    expect((thrown as LimitError).code).toBe("LIMIT_INVALID");
    expect((thrown as LimitError).message).toBe("KYP_RATE_LIMIT must be a whole number of requests per minute");
    expect((thrown as LimitError).hint).toContain("0 for no limit");
  });
});

describe("rateLimiter settings", () => {
  it.each([[0], [-1], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY], [MAX_PER_MINUTE + 1]])("refuses a limit of %s", (perMinute) => {
    expect(() => rateLimiter(perMinute)).toThrow(LimitError);
  });

  it.each([[0], [-3], [2.5], [Number.NaN]])("refuses maxClients of %s", (maxClients) => {
    expect(() => rateLimiter(10, { maxClients })).toThrow(LimitError);
  });

  it("takes the smallest and the largest limit", () => {
    expect(rateLimiter(1).take("a", T0)).toEqual({ allowed: true });
    expect(rateLimiter(MAX_PER_MINUTE).take("a", T0)).toEqual({ allowed: true });
  });

  it("remembers 10,000 clients when nothing else is said", () => {
    expect(DEFAULT_MAX_CLIENTS).toBe(10_000);
  });
});

describe("the burst and the refill", () => {
  it.each([[1], [2], [7], [60], [600], [1000], [12_000]])("allows exactly %i at once and refuses the next", (perMinute) => {
    const limiter = rateLimiter(perMinute);
    expect(burst(limiter, "a", perMinute + 25)).toBe(perMinute);
  });

  it("answers how long to wait, in whole seconds of at least one", () => {
    const limiter = rateLimiter(60);
    burst(limiter, "a", 60);
    expect(limiter.take("a", T0)).toEqual({ allowed: false, retryAfterSeconds: 1, first: true });
  });

  it("says a longer wait for a slower limit", () => {
    const limiter = rateLimiter(1);
    expect(limiter.take("a", T0).allowed).toBe(true);
    expect(limiter.take("a", T0)).toEqual({ allowed: false, retryAfterSeconds: 60, first: true });
    expect(limiter.take("a", T0 + 30_000)).toEqual({ allowed: false, retryAfterSeconds: 30, first: false });
    expect(limiter.take("a", T0 + 59_999)).toEqual({ allowed: false, retryAfterSeconds: 1, first: false });
    expect(limiter.take("a", T0 + 60_000)).toEqual({ allowed: true });
  });

  it("serves again once the time it said has passed", () => {
    const limiter = rateLimiter(60);
    burst(limiter, "a", 60);
    const refused = limiter.take("a", T0);
    expect(refused.allowed).toBe(false);
    if (refused.allowed) return;
    expect(limiter.take("a", T0 + refused.retryAfterSeconds * 1000).allowed).toBe(true);
  });

  it("a refused request costs nothing: asking while refused does not push the wait further", () => {
    const limiter = rateLimiter(60);
    burst(limiter, "a", 60);
    for (let i = 0; i < 500; i++) expect(limiter.take("a", T0).allowed).toBe(false);
    expect(limiter.take("a", T0 + 1000).allowed).toBe(true);
  });

  it("gives back one request per interval, not the whole burst", () => {
    const limiter = rateLimiter(60);
    burst(limiter, "a", 60);
    expect(burst(limiter, "a", 10, T0 + 1000)).toBe(1);
    expect(burst(limiter, "a", 10, T0 + 5000)).toBe(4);
  });

  it("gives the whole burst back after a minute of silence", () => {
    const limiter = rateLimiter(60);
    burst(limiter, "a", 60);
    expect(burst(limiter, "a", 200, T0 + 60_000)).toBe(60);
  });

  it("never allows more than twice the limit in any one minute", () => {
    const limiter = rateLimiter(120);
    let allowed = 0;
    for (let ms = 0; ms < 60_000; ms += 50) allowed += burst(limiter, "a", 5, T0 + ms);
    expect(allowed).toBeGreaterThanOrEqual(120);
    expect(allowed).toBeLessThanOrEqual(240);
  });

  it("a steady client under the limit is never refused", () => {
    const limiter = rateLimiter(60);
    for (let i = 0; i < 1000; i++) expect(limiter.take("a", T0 + i * 1000).allowed).toBe(true);
  });

  it("rounds the interval up when the limit does not divide a minute", () => {
    const limiter = rateLimiter(7);
    expect(burst(limiter, "a", 20)).toBe(7);
    // 60 s / 7 is 8.571428... s: at 8.571 s the next one is not due yet, at 8.572 s it is.
    expect(limiter.take("a", T0 + 8571).allowed).toBe(false);
    expect(limiter.take("a", T0 + 8572).allowed).toBe(true);
  });

  it("reports the first refusal of a burst and not the ones after it", () => {
    const limiter = rateLimiter(2);
    burst(limiter, "a", 2);
    expect(limiter.take("a", T0)).toMatchObject({ allowed: false, first: true });
    expect(limiter.take("a", T0)).toMatchObject({ allowed: false, first: false });
    expect(limiter.take("a", T0 + 30_000).allowed).toBe(true);
    expect(limiter.take("a", T0 + 30_000)).toMatchObject({ allowed: false, first: true });
  });

  it("takes a clock that goes backwards without allowing more", () => {
    const limiter = rateLimiter(3);
    burst(limiter, "a", 3);
    expect(limiter.take("a", T0 - 10_000).allowed).toBe(false);
  });

  it("uses the clock of the machine when no time is given", () => {
    const limiter = rateLimiter(2);
    expect(limiter.take("a").allowed).toBe(true);
    expect(limiter.take("a").allowed).toBe(true);
    expect(limiter.take("a").allowed).toBe(false);
  });
});

describe("clients", () => {
  it("counts each address on its own", () => {
    const limiter = rateLimiter(5);
    expect(burst(limiter, "10.0.0.1", 20)).toBe(5);
    expect(burst(limiter, "10.0.0.2", 20)).toBe(5);
    expect(burst(limiter, "::1", 20)).toBe(5);
    expect(limiter.clients).toBe(3);
  });

  it.each([["127.0.0.1"], ["::ffff:127.0.0.1"], ["::1"], ["unknown"], [""], ["__proto__"], ["constructor"], ["toString"]])("treats %j as a name and nothing else", (client) => {
    const limiter = rateLimiter(2);
    expect(burst(limiter, client, 5)).toBe(2);
    expect(limiter.clients).toBe(1);
  });

  it("forgets idle clients when it is full, and keeps the busy ones limited", () => {
    const limiter = rateLimiter(2, { maxClients: 3 });
    burst(limiter, "busy", 5);
    limiter.take("idle-1", T0);
    limiter.take("idle-2", T0);
    expect(limiter.clients).toBe(3);
    // A minute and a half later the idle ones are whole again and "busy" asked a moment ago.
    burst(limiter, "busy", 5, T0 + 89_000);
    limiter.take("new", T0 + 90_000);
    expect(limiter.clients).toBe(2);
    expect(limiter.take("busy", T0 + 90_000).allowed).toBe(false);
  });

  it("forgets the client it has known longest when none is idle", () => {
    const limiter = rateLimiter(2, { maxClients: 2 });
    burst(limiter, "first", 5);
    burst(limiter, "second", 5);
    expect(limiter.take("third", T0).allowed).toBe(true);
    expect(limiter.clients).toBe(2);
    // "second" is still remembered and still refused.
    expect(limiter.take("second", T0).allowed).toBe(false);
  });

  it("never remembers more than maxClients, whatever arrives", () => {
    const limiter = rateLimiter(1, { maxClients: 50 });
    for (let i = 0; i < 5000; i++) limiter.take(`client-${i}`, T0);
    expect(limiter.clients).toBe(50);
  });

  it("works with room for one client only", () => {
    const limiter = rateLimiter(1, { maxClients: 1 });
    expect(limiter.take("a", T0).allowed).toBe(true);
    expect(limiter.take("b", T0).allowed).toBe(true);
    expect(limiter.clients).toBe(1);
  });
});

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const USDC = "stellar:testnet/sep41:CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const PAYER = "stellar:testnet:CBKNBZEI5VNJAJNARNRXI7RX6GKBGSF7NWLZTXBKAGDYAHCC27PH7OSL";
const STORE = "stellar:testnet:GDQ6OAYCKEAFLFKGWI45PC4Q6HPNFCZBZLIZYTELC3BHQ3WSB6RQEMJT";
const rail = { protocol: "x402", network: "stellar:testnet" };
const PORT = 4893;

describe("the running evaluator", { timeout: 180_000 }, () => {
  let folder: string;
  let child: ChildProcess | undefined;
  const events: Record<string, unknown>[] = [];

  const start = (env: Record<string, string>): Promise<ChildProcess> => {
    const started = spawn(process.execPath, [MAIN], {
      env: { ...process.env, KYP_EVALUATOR_SEED_FILE: join(folder, "evaluator.seed"), KYP_POLICY_FILE: join(folder, "policy.json"), KYP_MCP_PORT: String(PORT), ...env },
      stdio: ["ignore", "ignore", "pipe"],
    });
    return new Promise((resolve, reject) => {
      let buffered = "";
      const timer = setTimeout(() => reject(new Error(`the evaluator did not start: ${buffered}`)), 30_000);
      started.stderr!.on("data", (chunk: Buffer) => {
        buffered += chunk.toString();
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";
        for (const line of lines) {
          try {
            const event = JSON.parse(line) as Record<string, unknown>;
            events.push(event);
            if (event.event === "listening") {
              clearTimeout(timer);
              resolve(started);
            }
          } catch {
            // not JSON: a warning of the runtime
          }
        }
      });
      started.on("exit", (code) => reject(new Error(`the evaluator exited with ${code}`)));
    });
  };
  const call = (id: number, path = "/mcp"): Promise<Response> =>
    fetch(`http://127.0.0.1:${PORT}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "kyp_check_payment", arguments: { payer: PAYER, payee: STORE, amount: { value: "1000000", asset: USDC, decimals: 7 }, rail } } }),
    });

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), "kyp-limit-"));
    const made = spawnSync(process.execPath, [MAIN, "keygen", join(folder, "evaluator.seed")], { encoding: "utf8" });
    if (made.status !== 0) throw new Error(`keygen failed: ${made.stderr}`);
    writeFileSync(join(folder, "policy.json"), JSON.stringify({ payers: [PAYER], rails: [rail], assets: [{ asset: USDC, decimals: 7, cap: "50000000" }], payees: [STORE] }));
    child = await start({ KYP_RATE_LIMIT: "3" });
  }, 180_000);

  afterAll(() => {
    child?.kill();
    rmSync(folder, { recursive: true, force: true });
  });

  it("says its limit when it starts", () => {
    expect(events.find((e) => e.event === "listening")).toMatchObject({ requestsPerMinute: 3 });
  });

  it("serves the requests inside the limit and answers 429 with Retry-After to the rest", async () => {
    const answers: Response[] = [];
    for (let i = 1; i <= 6; i++) answers.push(await call(i));
    expect(answers.slice(0, 3).map((a) => a.status)).toEqual([200, 200, 200]);
    for (const refused of answers.slice(3)) {
      expect(refused.status).toBe(429);
      expect(refused.headers.get("retry-after")).toMatch(/^[1-9]\d*$/);
      expect(refused.headers.get("content-type")).toBe("application/json");
      const body = (await refused.json()) as { code: string; message: string; hint: string };
      expect(body.code).toBe("RATE_LIMITED");
      expect(body.message).toBe("more than 3 requests a minute from this address");
      expect(body.hint).toContain("no verdict was issued");
      expect(JSON.stringify(body)).not.toContain("verdict\":");
    }
  });

  it("limits the wrong path too, before it answers 404", async () => {
    expect((await call(7, "/")).status).toBe(429);
  });

  it("logs the refusal once for the burst, with the address and without the request", () => {
    const logged = events.filter((e) => e.event === "rate_limited");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ process: "evaluator-mcp", perMinute: 3 });
    expect(typeof logged[0]!.client).toBe("string");
  });

  it.each([["abc"], ["-1"], ["1.5"], ["99999999999"]])("does not start with KYP_RATE_LIMIT=%s", (value) => {
    const run = spawnSync(process.execPath, [MAIN], {
      env: { ...process.env, KYP_EVALUATOR_SEED_FILE: join(folder, "evaluator.seed"), KYP_POLICY_FILE: join(folder, "policy.json"), KYP_MCP_PORT: String(PORT + 1), KYP_RATE_LIMIT: value },
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(run.status).toBe(1);
    const error = JSON.parse(run.stderr.trim().split("\n").pop()!) as { code: string; message: string; hint: string };
    expect(error.code).toBe("CONFIG_INVALID");
    expect(error.message).toBe("KYP_RATE_LIMIT must be a whole number of requests per minute");
    expect(error.hint).toContain("0 for no limit");
  });
});
