/**
 * The WebAuthn bridge, with a test standing in for the browser tab: it polls for
 * the next ceremony and posts a result, as `page.html` does. No passkey is
 * involved: the bridge only carries the ceremony out and the answer back.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createWebAuthnBridge, readJson, WebAuthnBridgeError, type WebAuthnBridge } from "../webauthn-bridge.ts";

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

async function start(options: { timeoutMs?: number } = {}): Promise<{ bridge: WebAuthnBridge; url: string }> {
  const bridge = createWebAuthnBridge(options);
  const server = createServer((req, res) => {
    void bridge.handle(req, res).then((handled) => {
      if (!handled) res.writeHead(404, { "content-type": "text/plain" }).end("not the bridge");
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { bridge, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

interface Polled {
  ceremony: { id: string; kind: string; optionsJSON: Record<string, unknown> } | null;
}
const next = async (url: string): Promise<Polled> => (await (await fetch(`${url}/webauthn/next`)).json()) as Polled;
const post = (url: string, body: unknown): Promise<Response> =>
  fetch(`${url}/webauthn/result`, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const creation = { challenge: "Y2hhbGxlbmdl", rp: { name: "KYP" }, user: { id: "dQ", name: "owner", displayName: "owner" }, pubKeyCredParams: [] } as never;
const request = { challenge: "c2lnbg", rpId: "localhost" } as never;
const registered = { id: "cred-1", rawId: "cred-1", type: "public-key", response: { attestationObject: "AA", clientDataJSON: "AA" } };
const signed = { id: "cred-1", rawId: "cred-1", type: "public-key", response: { signature: "AA", authenticatorData: "AA", clientDataJSON: "AA" } };

describe("a ceremony goes out to the browser and its answer comes back", () => {
  it("registration: the page gets the creation options and the caller gets the page's response", async () => {
    const { bridge, url } = await start();
    const result = bridge.webAuthn.startRegistration({ optionsJSON: creation });
    const { ceremony } = await next(url);
    expect(ceremony?.kind).toBe("register");
    expect(ceremony?.optionsJSON).toEqual(creation);
    const answer = await post(url, { id: ceremony!.id, response: registered });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ok: true });
    expect(await result).toEqual(registered);
  });

  it("authentication: the page gets the request options and the caller gets the signature", async () => {
    const { bridge, url } = await start();
    const result = bridge.webAuthn.startAuthentication({ optionsJSON: request });
    const { ceremony } = await next(url);
    expect(ceremony?.kind).toBe("authenticate");
    expect(ceremony?.optionsJSON).toEqual(request);
    await post(url, { id: ceremony!.id, response: signed });
    expect(await result).toEqual(signed);
  });

  it("a page already waiting gets the ceremony the moment it starts", async () => {
    const { bridge, url } = await start();
    const waiting = next(url);
    await sleep(50);
    const result = bridge.webAuthn.startAuthentication({ optionsJSON: request });
    const { ceremony } = await waiting;
    expect(ceremony?.kind).toBe("authenticate");
    await post(url, { id: ceremony!.id, response: signed });
    expect(await result).toEqual(signed);
  });

  it("two ceremonies are handed out in the order they were started", async () => {
    const { bridge, url } = await start();
    const first = bridge.webAuthn.startRegistration({ optionsJSON: creation });
    const second = bridge.webAuthn.startAuthentication({ optionsJSON: request });
    const a = await next(url);
    const b = await next(url);
    expect([a.ceremony?.kind, b.ceremony?.kind]).toEqual(["register", "authenticate"]);
    expect(a.ceremony?.id).not.toBe(b.ceremony?.id);
    // Answered out of order: each answer still reaches its own caller.
    await post(url, { id: b.ceremony!.id, response: signed });
    await post(url, { id: a.ceremony!.id, response: registered });
    expect(await first).toEqual(registered);
    expect(await second).toEqual(signed);
  });

  it("every ceremony has its own id, a UUID", async () => {
    const { bridge, url } = await start();
    const ids = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const result = bridge.webAuthn.startAuthentication({ optionsJSON: request });
      const { ceremony } = await next(url);
      expect(ceremony!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      ids.add(ceremony!.id);
      await post(url, { id: ceremony!.id, response: signed });
      await result;
    }
    expect(ids.size).toBe(5);
  });

  it("answers are never cached", async () => {
    const { bridge, url } = await start();
    const result = bridge.webAuthn.startAuthentication({ optionsJSON: request });
    const polled = await fetch(`${url}/webauthn/next`);
    expect(polled.headers.get("cache-control")).toBe("no-store");
    expect(polled.headers.get("content-type")).toBe("application/json");
    const { ceremony } = (await polled.json()) as Polled;
    const posted = await post(url, { id: ceremony!.id, response: signed });
    expect(posted.headers.get("cache-control")).toBe("no-store");
    await result;
  });

  it("a query string on either route is ignored", async () => {
    const { bridge, url } = await start();
    const result = bridge.webAuthn.startAuthentication({ optionsJSON: request });
    const { ceremony } = (await (await fetch(`${url}/webauthn/next?t=1`)).json()) as Polled;
    const posted = await fetch(`${url}/webauthn/result?t=2`, { method: "POST", body: JSON.stringify({ id: ceremony!.id, response: signed }) });
    expect(posted.status).toBe(200);
    expect(await result).toEqual(signed);
  });
});

describe("the owner does not complete the prompt", () => {
  it("an error from the page rejects with PASSKEY_REFUSED and says why", async () => {
    const { bridge, url } = await start();
    const result = bridge.webAuthn.startAuthentication({ optionsJSON: request });
    const outcome = result.catch((e: unknown) => e);
    const { ceremony } = await next(url);
    const answer = await post(url, { id: ceremony!.id, error: "NotAllowedError: the operation was cancelled" });
    expect(answer.status).toBe(200);
    const error = (await outcome) as WebAuthnBridgeError;
    expect(error).toBeInstanceOf(WebAuthnBridgeError);
    expect(error.code).toBe("PASSKEY_REFUSED");
    expect(error.message).toContain("NotAllowedError");
    expect(error.hint).not.toBe("");
  });

  it("an answer with neither a response nor an error counts as cancelled", async () => {
    const { bridge, url } = await start();
    const outcome = bridge.webAuthn.startRegistration({ optionsJSON: creation }).catch((e: unknown) => e);
    const { ceremony } = await next(url);
    await post(url, { id: ceremony!.id });
    const error = (await outcome) as WebAuthnBridgeError;
    expect(error.code).toBe("PASSKEY_REFUSED");
    expect(error.message).toContain("cancelled");
  });

  it("a very long error from the page is cut to 200 characters", async () => {
    const { bridge, url } = await start();
    const outcome = bridge.webAuthn.startAuthentication({ optionsJSON: request }).catch((e: unknown) => e);
    const { ceremony } = await next(url);
    await post(url, { id: ceremony!.id, error: "x".repeat(5000) });
    const error = (await outcome) as WebAuthnBridgeError;
    expect(error.message.match(/x+/)?.[0]).toHaveLength(200);
  });

  it("no page open: the ceremony times out with PASSKEY_TIMEOUT", async () => {
    const { bridge } = await start({ timeoutMs: 40 });
    const error = (await bridge.webAuthn.startAuthentication({ optionsJSON: request }).catch((e: unknown) => e)) as WebAuthnBridgeError;
    expect(error).toBeInstanceOf(WebAuthnBridgeError);
    expect(error.code).toBe("PASSKEY_TIMEOUT");
    expect(error.hint).toContain("owner page");
  });

  it("a ceremony that timed out is not handed to a page that arrives later", async () => {
    const { bridge, url } = await start({ timeoutMs: 40 });
    await bridge.webAuthn.startRegistration({ optionsJSON: creation }).catch(() => undefined);
    const live = bridge.webAuthn.startAuthentication({ optionsJSON: request });
    const { ceremony } = await next(url);
    expect(ceremony?.kind).toBe("authenticate");
    await post(url, { id: ceremony!.id, response: signed });
    expect(await live).toEqual(signed);
  });

  it("the page took the ceremony and never answered: it times out, and a late answer finds nothing", async () => {
    const { bridge, url } = await start({ timeoutMs: 60 });
    const outcome = bridge.webAuthn.startAuthentication({ optionsJSON: request }).catch((e: unknown) => e);
    const { ceremony } = await next(url);
    const error = (await outcome) as WebAuthnBridgeError;
    expect(error.code).toBe("PASSKEY_TIMEOUT");
    const late = await post(url, { id: ceremony!.id, response: signed });
    expect(late.status).toBe(404);
    expect(((await late.json()) as { code: string }).code).toBe("PASSKEY_UNKNOWN_CEREMONY");
  });

  it("a page that stopped waiting does not swallow the next ceremony", async () => {
    const { bridge, url } = await start();
    const gone = new AbortController();
    const abandoned = fetch(`${url}/webauthn/next`, { signal: gone.signal }).catch(() => "aborted");
    await sleep(50);
    gone.abort();
    expect(await abandoned).toBe("aborted");
    await sleep(50);
    const result = bridge.webAuthn.startAuthentication({ optionsJSON: request });
    const { ceremony } = await next(url);
    expect(ceremony?.kind).toBe("authenticate");
    await post(url, { id: ceremony!.id, response: signed });
    expect(await result).toEqual(signed);
  });
});

describe("answers the bridge does not accept", () => {
  const refused = async (response: Response, status: number, code: string): Promise<void> => {
    expect(response.status).toBe(status);
    const body = (await response.json()) as { code: string; message: string; hint: string };
    expect(body.code).toBe(code);
    expect(body.message).not.toBe("");
    expect(body.hint).not.toBe("");
  };

  it("an id nobody was given: 404 PASSKEY_UNKNOWN_CEREMONY", async () => {
    const { url } = await start();
    await refused(await post(url, { id: "6f0c1c2e-0000-4000-8000-000000000000", response: signed }), 404, "PASSKEY_UNKNOWN_CEREMONY");
  });

  it("no id at all: 404", async () => {
    const { url } = await start();
    await refused(await post(url, { response: signed }), 404, "PASSKEY_UNKNOWN_CEREMONY");
  });

  it("an id that is not text: 404, not a crash", async () => {
    const { url } = await start();
    for (const id of [1, true, null, ["x"], { toString: "x" }]) {
      await refused(await post(url, { id, response: signed }), 404, "PASSKEY_UNKNOWN_CEREMONY");
    }
  });

  it("an empty body: 404", async () => {
    const { url } = await start();
    await refused(await fetch(`${url}/webauthn/result`, { method: "POST" }), 404, "PASSKEY_UNKNOWN_CEREMONY");
  });

  it("the id of a ceremony still in the queue, never handed to a page: 404, and the ceremony stays", async () => {
    const { bridge, url } = await start();
    const result = bridge.webAuthn.startAuthentication({ optionsJSON: request });
    await refused(await post(url, { id: "guess", response: signed }), 404, "PASSKEY_UNKNOWN_CEREMONY");
    const { ceremony } = await next(url);
    await post(url, { id: ceremony!.id, response: signed });
    expect(await result).toEqual(signed);
  });

  it("the same answer twice: the second finds nothing, and the caller got the first", async () => {
    const { bridge, url } = await start();
    const result = bridge.webAuthn.startAuthentication({ optionsJSON: request });
    const { ceremony } = await next(url);
    expect((await post(url, { id: ceremony!.id, response: signed })).status).toBe(200);
    await refused(await post(url, { id: ceremony!.id, response: { forged: true } }), 404, "PASSKEY_UNKNOWN_CEREMONY");
    expect(await result).toEqual(signed);
  });

  it("an answer for one ceremony cannot settle another", async () => {
    const { bridge, url } = await start({ timeoutMs: 150 });
    const first = bridge.webAuthn.startAuthentication({ optionsJSON: request });
    const second = bridge.webAuthn.startAuthentication({ optionsJSON: request }).catch((e: unknown) => e);
    const a = await next(url);
    await next(url);
    await post(url, { id: a.ceremony!.id, response: signed });
    expect(await first).toEqual(signed);
    expect(((await second) as WebAuthnBridgeError).code).toBe("PASSKEY_TIMEOUT");
  });

  it("a body that is not JSON: 400 PASSKEY_BAD_REQUEST, and the ceremony is still open", async () => {
    const { bridge, url } = await start();
    const result = bridge.webAuthn.startAuthentication({ optionsJSON: request });
    const { ceremony } = await next(url);
    await refused(await post(url, "{not json"), 400, "PASSKEY_BAD_REQUEST");
    await post(url, { id: ceremony!.id, response: signed });
    expect(await result).toEqual(signed);
  });

  it("JSON that is not an object: 400", async () => {
    const { url } = await start();
    for (const body of ["[]", '"text"', "7", "null", "true"]) await refused(await post(url, body), 400, "PASSKEY_BAD_REQUEST");
  });

  it("a body over 64 KiB: 400, without reading it all into the answer", async () => {
    const { url } = await start();
    await refused(await post(url, { id: "x", error: "y".repeat(70 * 1024) }), 400, "PASSKEY_BAD_REQUEST");
  });
});

describe("requests that are not for the bridge", () => {
  it("other paths and other methods are left to the caller", async () => {
    const { url } = await start();
    const tries: [string, string][] = [
      ["GET", "/"],
      ["GET", "/webauthn"],
      ["GET", "/webauthn/result"],
      ["POST", "/webauthn/next"],
      ["PUT", "/webauthn/result"],
      ["DELETE", "/webauthn/next"],
      ["GET", "/webauthn/next/"],
      ["GET", "/WEBAUTHN/next"],
      ["GET", "/api/webauthn/next"],
    ];
    for (const [method, path] of tries) {
      const response = await fetch(`${url}${path}`, { method });
      expect([method, path, response.status, await response.text()]).toEqual([method, path, 404, "not the bridge"]);
    }
  });
});

describe("readJson", () => {
  const through = async (body: string | undefined, limit?: number): Promise<unknown> => {
    let outcome: unknown;
    const server = createServer((req, res) => {
      void readJson(req, limit).then(
        (value) => ((outcome = { value }), res.end("ok")),
        (error: unknown) => ((outcome = { error: (error as Error).message }), res.end("ok")),
      );
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { method: "POST", ...(body !== undefined && { body }) });
    return outcome;
  };

  it("reads a JSON body", async () => {
    expect(await through('{"a":[1,"é"]}')).toEqual({ value: { a: [1, "é"] } });
  });
  it("an empty body is an empty object", async () => {
    expect(await through(undefined)).toEqual({ value: {} });
  });
  it("refuses a body over the limit", async () => {
    expect(await through("x".repeat(200), 100)).toEqual({ error: "request body too large" });
  });
  it("accepts a body exactly at the limit", async () => {
    const body = JSON.stringify("x".repeat(98));
    expect(body).toHaveLength(100);
    expect(await through(body, 100)).toEqual({ value: "x".repeat(98) });
  });
  it("throws on text that is not JSON", async () => {
    expect(await through("{")).toHaveProperty("error");
  });
});
