import { describe, expect, it } from "vitest";
import { ApiUnavailable, createApi } from "../lib/api.ts";
import { EVENTS } from "./fixtures/events.ts";
import { FULL_JOB } from "./fixtures/jobs.ts";

type Route = (url: URL, init?: RequestInit) => Response | Promise<Response>;

function fakeFetch(routes: Record<string, Route>, seen: { url: string; init?: RequestInit }[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({ url: String(input), init });
    const route = routes[url.pathname];
    if (!route) return Response.json({ code: "NOT_FOUND" }, { status: 404 });
    return route(url, init);
  }) as typeof fetch;
}

const json = (body: unknown, status = 200): Route => () => Response.json(body, { status });

describe("createApi", () => {
  it("lists jobs and gets one, newest first as the API serves them", async () => {
    const api = createApi({ apiUrl: "http://api.test" }, fakeFetch({ "/jobs": json([FULL_JOB]), "/jobs/1": json(FULL_JOB) }));
    expect(await api.listJobs()).toEqual([FULL_JOB]);
    expect((await api.getJob(1))?.jobId).toBe(1);
  });

  it("reads an unknown job as null, not as an error", async () => {
    const api = createApi({ apiUrl: "http://api.test" }, fakeFetch({ "/jobs/9": json({ code: "NO_JOB" }, 404) }));
    expect(await api.getJob(9)).toBeNull();
  });

  it("does not hide a server error", async () => {
    const api = createApi({ apiUrl: "http://api.test" }, fakeFetch({ "/jobs/1": json({ code: "INTERNAL" }, 500) }));
    await expect(api.getJob(1)).rejects.toThrow(/INTERNAL/);
  });

  it("pages through the whole event log", async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({ ...EVENTS[0]!, seq: i + 1 }));
    const page2 = [{ ...EVENTS[0]!, seq: 1001 }];
    const api = createApi(
      { apiUrl: "http://api.test" },
      fakeFetch({ "/events": (u) => Response.json(u.searchParams.get("since") === "0" ? page1 : page2) }),
    );
    const all = await api.events();
    expect(all).toHaveLength(1001);
    expect(all.at(-1)?.seq).toBe(1001);
  });

  it("reads registry records, addresses and history; a missing record is null", async () => {
    const api = createApi(
      { apiUrl: "http://api.test" },
      fakeFetch({
        "/registry/mill.pcbx.eth/text/agent-context": json({ value: "Honest", block: 1 }),
        "/registry/mill.pcbx.eth/address": json({ address: "0xabc" }),
        "/registry/mill.pcbx.eth/history/eth.pcbx.pcb.ratecard": json([{ block: 1, value: "{}" }]),
      }),
    );
    expect(await api.text("mill.pcbx.eth", "agent-context")).toBe("Honest");
    expect(await api.text("mill.pcbx.eth", "nope")).toBeNull();
    expect(await api.address("mill.pcbx.eth")).toBe("0xabc");
    expect(await api.address("nobody.pcbx.eth")).toBeNull();
    expect(await api.history("mill.pcbx.eth", "eth.pcbx.pcb.ratecard")).toEqual([{ block: 1, value: "{}" }]);
  });

  it("escapes a name that is not a plain path segment", async () => {
    const seen: { url: string }[] = [];
    const api = createApi({ apiUrl: "http://api.test" }, fakeFetch({}, seen));
    await api.text("a/b", "agent-endpoint[web]");
    expect(seen[0]?.url).toBe("http://api.test/registry/a%2Fb/text/agent-endpoint%5Bweb%5D");
  });

  it("reads the ledger balances and ignores rows that are not balances", async () => {
    const api = createApi(
      { apiUrl: "http://api.test" },
      fakeFetch({ "/ledger/balances": json([{ address: "0x1", balance: 5 }, { address: "x", balance: "no" }, "junk"]) }),
    );
    expect(await api.balances()).toEqual([{ address: "0x1", balance: 5 }]);
  });

  it("reads a file as bytes, and a missing one as null", async () => {
    const api = createApi(
      { apiUrl: "http://api.test" },
      fakeFetch({ "/files/0xaa": () => new Response(new Uint8Array([1, 2, 3])) }),
    );
    expect(await api.file("0xaa")).toEqual(new Uint8Array([1, 2, 3]));
    expect(await api.file("0xbb")).toBeNull();
  });

  it("never reads from a cache, and gives up on a slow API", async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const api = createApi({ apiUrl: "http://api.test" }, fakeFetch({ "/jobs": json([]) }, seen));
    await api.listJobs();
    expect(seen[0]?.init?.cache).toBe("no-store");
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("says the API is unreachable when the connection fails", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const api = createApi({ apiUrl: "http://api.test/" }, down);
    const err = await api.listJobs().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiUnavailable);
    expect((err as ApiUnavailable).apiUrl).toBe("http://api.test");
    await expect(api.file("0xaa")).rejects.toBeInstanceOf(ApiUnavailable);
    await expect(api.balances()).rejects.toBeInstanceOf(ApiUnavailable);
  });
});
