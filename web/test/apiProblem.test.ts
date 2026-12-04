import { RemoteError } from "@fabswarm/core";
import { describe, expect, it } from "vitest";
import { ApiUnavailable } from "../lib/api.ts";
import { checkApiHealth, describeApiProblem, explainApiFailure, type ApiProblem } from "../lib/apiProblem.ts";

const answer = (body: unknown, status = 200): typeof fetch => (async () => Response.json(body, { status })) as typeof fetch;
const refused: typeof fetch = (async () => {
  throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
}) as typeof fetch;

describe("checkApiHealth: is the market API the thing answering at PCBX_API_URL?", () => {
  it("phase 1: 200 { ok: true }", async () => {
    expect(await checkApiHealth("http://a.test", answer({ ok: true }))).toEqual({ kind: "ok", mode: "local" });
  });

  it("chain mode, caught up: 200 { ok: true, mode: 'chain' }", async () => {
    expect(await checkApiHealth("http://a.test", answer({ ok: true, mode: "chain", chainId: 31337 }))).toEqual({ kind: "ok", mode: "chain" });
  });

  it("chain mode, indexer behind: 503 { ok: false, lagging, mode: 'chain' } is the API, not a wrong URL", async () => {
    const lag = answer({ ok: false, lagging: "head 120, indexed 80", mode: "chain", chainId: 31337, contract: "0x1", indexedBlock: 80, head: 120 }, 503);
    expect(await checkApiHealth("http://a.test", lag)).toEqual({ kind: "lagging", reason: "head 120, indexed 80" });
  });

  it("another program: any other answer, e.g. a JSON 404", async () => {
    expect(await checkApiHealth("http://a.test", answer({ type: "error" }, 404))).toEqual({ kind: "other", status: 404 });
    expect(await checkApiHealth("http://a.test", answer({ hello: 1 }))).toEqual({ kind: "other", status: 200 });
    const html = (async () => new Response("<html>", { status: 200 })) as typeof fetch;
    expect(await checkApiHealth("http://a.test", html)).toEqual({ kind: "other", status: 200 });
  });

  it("nothing: the connection fails", async () => {
    expect(await checkApiHealth("http://a.test", refused)).toEqual({ kind: "none" });
  });

  it("asks GET <apiUrl>/health without a trailing-slash double", async () => {
    const seen: string[] = [];
    const f = (async (u: string | URL | Request) => {
      seen.push(String(u));
      return Response.json({ ok: true });
    }) as typeof fetch;
    await checkApiHealth("http://a.test/", f);
    expect(seen).toEqual(["http://a.test/health"]);
  });
});

describe("explainApiFailure", () => {
  it("explains an ApiUnavailable with what was asked, what came back and what /health says", async () => {
    const e = new ApiUnavailable("http://localhost:8787", null, { url: "http://localhost:8787/events?since=0&limit=1000", status: 404, code: null });
    expect(await explainApiFailure(e, "http://localhost:8787", answer({ type: "error" }, 404))).toEqual({
      apiUrl: "http://localhost:8787",
      url: "http://localhost:8787/events?since=0&limit=1000",
      status: 404,
      code: null,
      health: { kind: "other", status: 404 },
    });
  });

  it("explains a RemoteError (the API answered 2xx with something unreadable) too", async () => {
    const p = await explainApiFailure(new RemoteError("BAD_RESPONSE", 200), "http://a.test", answer({ ok: true }));
    expect(p).toMatchObject({ url: null, status: 200, code: "BAD_RESPONSE", health: { kind: "ok" } });
  });

  it("returns null for anything that is not about the API, so the page still throws real bugs", async () => {
    expect(await explainApiFailure(new TypeError("x is undefined"), "http://a.test", answer({ ok: true }))).toBeNull();
  });
});

describe("describeApiProblem: plain words, the URL, the status, the likely fix", () => {
  const base = { apiUrl: "http://localhost:8787", url: "http://localhost:8787/events?since=0&limit=1000", status: 404, code: null } as const;
  const text = (p: ApiProblem) => {
    const d = describeApiProblem(p);
    return [d.title, ...d.body, ...d.commands].join("\n");
  };

  it("another program on the port: says so, names the request and its status, and how to move the API", () => {
    const t = text({ ...base, health: { kind: "other", status: 404 } });
    expect(t).toMatch(/not the fabswarm API/);
    expect(t).toContain("GET http://localhost:8787/events?since=0&limit=1000 answered HTTP 404");
    expect(t).toContain("http://localhost:8787/health");
    expect(t).toMatch(/PCBX_API_URL=http:\/\/localhost:8790 pnpm -F web dev/);
    expect(t).toMatch(/PCBX_API_PORT=8790 make demo/);
  });

  it("nothing listening: start the API, or set PCBX_API_URL", () => {
    const t = text({ ...base, status: null, url: null, health: { kind: "none" } });
    expect(t).toMatch(/not reachable at http:\/\/localhost:8787/);
    expect(t).toMatch(/pnpm -F @fabswarm\/api start/);
    expect(t).toMatch(/PCBX_API_URL/);
  });

  it("chain indexer behind: the API is up, here is the reason, wait", () => {
    const t = text({ ...base, status: 503, health: { kind: "lagging", reason: "head 120, indexed 80" } });
    expect(t).toMatch(/is up, but its chain indexer is behind/);
    expect(t).toContain("head 120, indexed 80");
    expect(t).not.toMatch(/not the fabswarm API/);
  });

  it("the market API itself failed: names the request, status and the API's code, points at its log", () => {
    const t = text({ ...base, url: "http://localhost:8787/jobs", status: 500, code: "INTERNAL", health: { kind: "ok", mode: "local" } });
    expect(t).toContain("GET http://localhost:8787/jobs answered HTTP 500 (INTERNAL)");
    expect(t).toMatch(/log/);
  });

  it("the market API is up but this request timed out", () => {
    const t = text({ ...base, status: null, health: { kind: "ok", mode: "local" } });
    expect(t).toMatch(/did not answer/);
    expect(t).toContain("GET http://localhost:8787/events?since=0&limit=1000");
  });
});
