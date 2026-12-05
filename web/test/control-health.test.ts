import { describe, expect, it } from "vitest";
import { buildTargets, checkAll, checkService, designerActivity, serviceActivity, type ServiceTarget } from "../lib/control/health.ts";
import { buildNameBook } from "../lib/names.ts";
import { EVENTS } from "./fixtures/events.ts";
import { T0 } from "./fixtures/jobs.ts";
import { NAME_RECORDS } from "./fixtures/registry.ts";

const book = buildNameBook(NAME_RECORDS);
const target = (over: Partial<ServiceTarget> = {}): ServiceTarget => ({ id: "api", label: "API", url: "http://localhost:8787", simulated: false, note: null, ...over });
const reply = (status: number, body: unknown = { ok: true }) => async () => new Response(JSON.stringify(body), { status });

describe("checkService: up or down, with a short timeout", () => {
  it("is up when /health answers 200", async () => {
    const seen: string[] = [];
    const r = await checkService(target(), async (u) => (seen.push(String(u)), new Response("{}")), 500);
    expect(r).toMatchObject({ up: true, detail: "answers /health" });
    expect(seen).toEqual(["http://localhost:8787/health"]);
  });

  it("strips a trailing slash from the endpoint", async () => {
    const seen: string[] = [];
    await checkService(target({ url: "http://localhost:8791/" }), async (u) => (seen.push(String(u)), new Response("{}")), 500);
    expect(seen).toEqual(["http://localhost:8791/health"]);
  });

  it("is down on a non-200 answer", async () => {
    expect(await checkService(target(), reply(503), 500)).toMatchObject({ up: false, detail: "HTTP 503" });
  });

  it("is down when the connection is refused, without leaking the error object", async () => {
    const r = await checkService(target(), async () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8787"), { code: "ECONNREFUSED" }) });
    }, 500);
    expect(r).toMatchObject({ up: false });
    expect(r.detail).toMatch(/not running|refused/i);
  });

  it("is down when it does not answer in time, and does not wait for it", async () => {
    const t0 = Date.now();
    const r = await checkService(target(), (_u, init) => new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("timeout", "TimeoutError")))), 40);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r).toMatchObject({ up: false, detail: expect.stringMatching(/no answer within/) });
  });

  it("is down, saying why, when the registry has no endpoint", async () => {
    expect(await checkService(target({ url: null }), reply(200), 500)).toMatchObject({ up: false, detail: expect.stringMatching(/no endpoint/) });
  });

  it("carries the SIMULATED flag through", async () => {
    expect((await checkService(target({ simulated: true }), reply(200), 500)).simulated).toBe(true);
  });

  it("checkAll runs them together and keeps the order", async () => {
    const out = await checkAll([target({ id: "a" }), target({ id: "b", url: null }), target({ id: "c" })], reply(200), 500);
    expect(out.map((x) => [x.id, x.up])).toEqual([["a", true], ["b", false], ["c", true]]);
  });
});

describe("buildTargets: which services to probe, from the registry", () => {
  const endpoints = { "verifier.fabswarm.eth": "http://localhost:8788", "mill.fabswarm.eth": "http://localhost:8791", "sim.fabswarm.eth": "http://localhost:8792" };

  it("the API, the verifier and each listed manufacturer, with the sim flagged SIMULATED", () => {
    const t = buildTargets({ apiUrl: "http://localhost:8787", book, endpoints, rootName: "fabswarm.eth" });
    expect(t.map((x) => [x.id, x.url, x.simulated])).toEqual([
      ["api", "http://localhost:8787", false],
      ["verifier.fabswarm.eth", "http://localhost:8788", false],
      ["mill.fabswarm.eth", "http://localhost:8791", false],
      ["sim.fabswarm.eth", "http://localhost:8792", true],
    ]);
  });

  it("falls back to the demo ports when the registry lists no endpoint, and says so", () => {
    const t = buildTargets({ apiUrl: "http://localhost:8787", book, endpoints: {}, rootName: "fabswarm.eth" });
    expect(t.find((x) => x.id === "mill.fabswarm.eth")).toMatchObject({ url: "http://localhost:8791", note: expect.stringMatching(/demo port/) });
    expect(t.find((x) => x.id === "verifier.fabswarm.eth")?.url).toBe("http://localhost:8788");
  });

  it("a manufacturer without a known port has no url", () => {
    const b = buildNameBook([...NAME_RECORDS, { name: "z.fabswarm.eth", role: "manufacturer", address: null, agentContext: null }]);
    expect(buildTargets({ apiUrl: "http://x", book: b, endpoints: {}, rootName: "fabswarm.eth" }).find((x) => x.id === "z.fabswarm.eth")?.url).toBeNull();
  });
});

describe("off-site agents: a loopback endpoint seen from a public website", () => {
  const endpoints = { "verifier.fabswarm.eth": "http://localhost:8788", "mill.fabswarm.eth": "http://127.0.0.1:8791", "sim.fabswarm.eth": "https://sim.example.org" };

  it("is marked elsewhere, never probed, and never reported down", async () => {
    const t = buildTargets({ apiUrl: "https://api.example.org", book, endpoints, rootName: "fabswarm.eth" });
    expect(t.map((x) => [x.id, !!x.elsewhere])).toEqual([
      ["api", false],
      ["verifier.fabswarm.eth", true],
      ["mill.fabswarm.eth", true],
      ["sim.fabswarm.eth", false],
    ]);
    let probed = 0;
    const s = await checkService(t[1]!, async () => {
      probed++;
      return new Response("{}");
    });
    expect(probed).toBe(0);
    expect(s).toMatchObject({ up: false, elsewhere: true, detail: expect.stringMatching(/team's own machine/) });
  });

  it("a local website still probes loopback endpoints", () => {
    const t = buildTargets({ apiUrl: "http://localhost:8787", book, endpoints, rootName: "fabswarm.eth" });
    expect(t.some((x) => x.elsewhere)).toBe(false);
  });

  it("serviceActivity finds each agent's latest act on the board", () => {
    const seen = serviceActivity(EVENTS, book, "verifier.fabswarm.eth");
    const scored = EVENTS.filter((e) => e.type === "Scored");
    if (scored.length > 0) expect(seen.get("verifier.fabswarm.eth")).toMatchObject({ what: "scored", at: Math.max(...scored.map((e) => e.ts)) });
    for (const v of seen.values()) expect(v.at).toBeGreaterThan(0);
  });
});

describe("designerActivity: designers have no port, so they are seen through the events they cause", () => {
  it("reports each listed designer's latest action and when", () => {
    const rows = designerActivity(EVENTS, book, T0 + 100);
    const d3 = rows.find((r) => r.name === "d3.fabswarm.eth")!;
    expect(d3).toMatchObject({ lastType: "Scored", lastJobId: 1, lastAt: T0 + 19, ageSeconds: 81 });
    expect(rows.map((r) => r.name)).toEqual(["d1.fabswarm.eth", "d2.fabswarm.eth", "d3.fabswarm.eth"]);
  });

  it("a designer that has not acted yet is 'not seen yet', which is not 'down'", () => {
    const rows = designerActivity([], book, T0);
    expect(rows.every((r) => r.lastType === null && r.lastAt === null && r.ageSeconds === null)).toBe(true);
  });

  it("only counts the designer's own actions, not payments or other people's events", () => {
    const rows = designerActivity(EVENTS.filter((e) => e.type === "Payment"), book, T0 + 100);
    expect(rows.every((r) => r.lastType === null)).toBe(true);
  });
});
