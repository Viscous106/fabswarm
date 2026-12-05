// withApiToken: the bearer token that lets the trusted callers write to a read-only API (PCBX_WRITE_TOKEN on the API, PCBX_API_TOKEN here).
// It is added only to non-read requests to the API's own origin: never to a manufacturer, never over an Authorization the caller set.
import { describe, expect, it } from "vitest";
import { withApiToken } from "../src/index.ts";

const API = "https://api.example.test";
const TOKEN = "t".repeat(24);

function recorder() {
  const seen: { url: string; method: string; auth: string | null }[] = [];
  const base = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    seen.push({ url, method, auth: headers.get("authorization") });
    return new Response("{}");
  }) as typeof fetch;
  return { base, seen };
}

describe("withApiToken", () => {
  it("returns the very same fetch when there is no token (unset, empty)", () => {
    const { base } = recorder();
    expect(withApiToken(base, API, undefined)).toBe(base);
    expect(withApiToken(base, API, "")).toBe(base);
  });

  it("adds the bearer to a POST to the API's own origin, string URL and Request alike", async () => {
    const { base, seen } = recorder();
    const f = withApiToken(base, API, TOKEN);
    await f(`${API}/files`, { method: "POST", body: "x" });
    await f(new Request(`${API}/logs/quote`, { method: "POST", body: "{}" }));
    expect(seen.map((s) => s.auth)).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
  });

  it("keeps the headers the caller set", async () => {
    let got: Headers | undefined;
    const f = withApiToken((async (_u: unknown, init?: RequestInit) => ((got = new Headers(init?.headers)), new Response("{}"))) as typeof fetch, API, TOKEN);
    await f(`${API}/files`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: "x" });
    expect(got!.get("content-type")).toBe("application/octet-stream");
    expect(got!.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("never adds it to a read", async () => {
    const { base, seen } = recorder();
    const f = withApiToken(base, API, TOKEN);
    await f(`${API}/jobs`);
    await f(`${API}/jobs`, { method: "GET" });
    await f(`${API}/jobs`, { method: "HEAD" });
    expect(seen.map((s) => s.auth)).toEqual([null, null, null]);
  });

  it("never sends it to another origin: a manufacturer, another port, a look-alike host", async () => {
    const { base, seen } = recorder();
    const f = withApiToken(base, API, TOKEN);
    await f("http://localhost:8791/print", { method: "POST", body: "{}" });
    await f("https://api.example.test:8443/files", { method: "POST", body: "x" });
    await f("https://api.example.test.evil.test/files", { method: "POST", body: "x" });
    await f("http://api.example.test/files", { method: "POST", body: "x" });
    expect(seen.map((s) => s.auth)).toEqual([null, null, null, null]);
  });

  it("does not replace an Authorization the caller already set (the registry operator token)", async () => {
    const { base, seen } = recorder();
    const f = withApiToken(base, API, TOKEN);
    await f(`${API}/registry/a/text/b`, { method: "PUT", headers: { authorization: "Bearer operator" }, body: "{}" });
    expect(seen[0]!.auth).toBe("Bearer operator");
  });

  it("an API URL with a path or a trailing slash still matches by origin", async () => {
    const { base, seen } = recorder();
    const f = withApiToken(base, `${API}/`, TOKEN);
    await f(`${API}/files`, { method: "POST", body: "x" });
    expect(seen[0]!.auth).toBe(`Bearer ${TOKEN}`);
  });

  it("does not follow a redirect while carrying the token (redirect: error)", async () => {
    let init: RequestInit | undefined;
    const f = withApiToken((async (_u: unknown, i?: RequestInit) => ((init = i), new Response("{}"))) as typeof fetch, API, TOKEN);
    await f(`${API}/files`, { method: "POST", body: "x" });
    expect(init!.redirect).toBe("error");
  });

  it("never sends the token over plain http to a real host (it would cross the network in clear), but does to loopback", async () => {
    const plain = recorder();
    const f = withApiToken(plain.base, "http://api.example.test", TOKEN);
    expect(f).toBe(plain.base); // nothing to wrap: the token has nowhere safe to go
    for (const loop of ["http://localhost:8790", "http://127.0.0.1:8790", "http://[::1]:8790"]) {
      const r = recorder();
      await withApiToken(r.base, loop, TOKEN)(`${loop}/files`, { method: "POST", body: "x" });
      expect(r.seen[0]!.auth, loop).toBe(`Bearer ${TOKEN}`);
    }
    for (const fake of ["http://localhost.evil.example", "http://127.0.0.1.evil.example", "http://localhost@evil.example", "http://10.0.0.5"]) {
      const r = recorder();
      const g = withApiToken(r.base, fake, TOKEN);
      expect(g, fake).toBe(r.base);
    }
  });
});

