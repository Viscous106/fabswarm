import { describe, expect, it } from "vitest";
import { ApiUnavailable, createApi } from "../lib/api.ts";
import { createLoaders } from "../lib/loaders.ts";
import { MILL, REPORT_D3, SIM } from "./fixtures/addresses.ts";
import { fakeApi, fakeData } from "./fixtures/fakeApi.ts";
import { EVENTS } from "./fixtures/events.ts";

const cfg = { publicApiUrl: "http://public.test:8787", rootName: "fabswarm.eth" };
const loaders = (calls: string[] = [], data = fakeData()) => createLoaders(fakeApi(data, calls), cfg);

describe("loadBoard", () => {
  it("gives a row per job, the names that resolved, and where the live stream should start", async () => {
    const page = await loaders().loadBoard();
    expect(page.rows.map((r) => r.job.jobId)).toEqual([3, 2, 1]);
    expect(page.rows.find((r) => r.job.jobId === 1)?.winner?.name).toBe("d3.fabswarm.eth");
    expect(page.lastSeq).toBe(EVENTS.at(-1)!.seq);
    expect(page.manufacturers.map((p) => p.name)).toEqual(["mill.fabswarm.eth", "sim.fabswarm.eth"]);
    expect(page.manufacturers.find((p) => p.name === "sim.fabswarm.eth")?.simulated).toBe(true);
  });

  it("finds the newest refused quote for the front page", async () => {
    const page = await loaders().loadBoard();
    expect(page.latestRefusal).toMatchObject({ jobId: 1, manufacturer: { name: "sim.fabswarm.eth" }, quoted: "54348000", expected: 38820000 });
  });
});

describe("loadJob", () => {
  it("returns null for a job that does not exist", async () => {
    expect(await loaders().loadJob(99)).toBeNull();
  });

  it("builds the timeline, the receipts and the winner's report for a finished job", async () => {
    const page = (await loaders().loadJob(1))!;
    expect(page.job.jobId).toBe(1);
    expect(page.steps.length).toBeGreaterThan(10);
    expect(page.receipts.map((r) => [r.manufacturer.name, r.verdict])).toEqual([
      ["sim.fabswarm.eth", "refused"],
      ["mill.fabswarm.eth", "paid"],
    ]);
    expect(page.winnerReport?.report.features.areaMm2).toBe(812);
    expect(page.winnerReportHash).toBe(REPORT_D3);
    expect(page.receipts[0]?.arithmetic?.total).toBe(38820000);
  });

  it("flags a report whose bytes do not hash to the hash on the board", async () => {
    const page = (await loaders().loadJob(1))!;
    // the fixture's report hash is a stand-in, not the keccak of the bytes, so the page must not call it verified
    expect(page.winnerReport?.verified).toBe(false);
  });

  it("puts the report's own image in the verify command", async () => {
    const page = (await loaders().loadJob(1))!;
    const scored = page.steps.filter((s) => s.label === "Scored").at(-1)!;
    const cmd = scored.also.find((p) => p.kind === "command")!.value;
    expect(cmd).toContain("--image sha256:feedface");
    expect(cmd).toContain("http://public.test:8787/files/");
    expect(cmd).toContain("fabswarm-pipeline:dev verify");
  });

  it("still renders when a report cannot be fetched: no arithmetic, and a note saying why", async () => {
    const data = fakeData();
    const api = fakeApi(data);
    const noFiles = { ...api, file: async () => null };
    const page = (await createLoaders(noFiles, cfg).loadJob(1))!;
    expect(page.winnerReport).toBeNull();
    expect(page.receipts[0]?.arithmetic).toBeNull();
    expect(page.receipts[0]?.note).toMatch(/report could not be read/);
  });

  it("has no receipts for a job with no quotes, and no winner report before there is a winner", async () => {
    const page = (await loaders().loadJob(3))!;
    expect(page.steps).toEqual([]);
    expect(page.receipts).toEqual([]);
    expect(page.winnerReport).toBeNull();
    expect(page.winnerReportHash).toBeNull();
  });

  it("reads each remote thing once: one events fetch for the whole page", async () => {
    const calls: string[] = [];
    await loaders(calls).loadJob(1);
    expect(calls.filter((c) => c === "events")).toHaveLength(1);
  });
});

describe("loadFlow", () => {
  it("groups payments, resolves the balances' names and leaves out empty accounts", async () => {
    const page = await loaders().loadFlow();
    expect(page.groups.map((g) => g.jobId)).toEqual([2, 1, 0]);
    expect(page.balances.map((b) => b.party.label)).toEqual([
      "0x00000000000000000000000000000000000000c1",
      "d3.fabswarm.eth",
      "mill.fabswarm.eth",
      "verifier.fabswarm.eth",
    ]);
    expect(page.balances[0]?.party.listed).toBe(false);
    expect(page.balances.every((b) => b.balance > 0)).toBe(true);
  });
});

describe("loadName", () => {
  it("returns null for a name the registry knows nothing about", async () => {
    expect(await loaders().loadName("ghost.fabswarm.eth")).toBeNull();
  });

  it("gives the SIMULATED manufacturer's records, card, history and what it quoted", async () => {
    const page = (await loaders().loadName("sim.fabswarm.eth"))!;
    expect(page.party).toMatchObject({ name: "sim.fabswarm.eth", simulated: true, role: "manufacturer" });
    expect(page.address).toBe(SIM);
    expect(page.card?.v === 1 ? page.card.base : null).toBe(30000000);
    expect(page.rules?.layers).toBe(1);
    expect(page.history.map((h) => h.block)).toEqual([1]);
    expect(page.quotes.map((q) => [q.jobId, q.entry.ok])).toEqual([[1, false]]);
  });

  it("gives the mill's endpoint and class, and its accepted quote", async () => {
    const page = (await loaders().loadName("mill.fabswarm.eth"))!;
    expect(page.address).toBe(MILL);
    expect(page.endpoint).toBe("http://localhost:8791");
    expect(page.class).toBe("Agent");
    expect(page.cardHash).toMatch(/^0x20fa9e1c/);
    expect(page.quotes.map((q) => q.entry.ok)).toEqual([true]);
  });

  it("shows the verifier's price and image", async () => {
    const page = (await loaders().loadName("verifier.fabswarm.eth"))!;
    expect(page.verifier).toEqual({ price: "10000000", image: "fabswarm-pipeline:dev" });
    expect(page.card).toBeNull();
  });

  it("keeps an unreadable card as raw text", async () => {
    const data = fakeData();
    data.text["mill.fabswarm.eth|eth.fabswarm.pcb.ratecard"] = "{broken";
    const page = (await loaders(undefined, data).loadName("mill.fabswarm.eth"))!;
    expect(page.card).toBeNull();
    expect(page.cardRaw).toBe("{broken");
  });
});

describe("loadShell", () => {
  it("gives the sequence number the live stream starts after", async () => {
    expect((await loaders().loadShell()).lastSeq).toBe(EVENTS.at(-1)!.seq);
  });

  it("lists the manufacturers for the navigation, flagging the SIMULATED one", async () => {
    expect((await loaders().loadShell()).manufacturers).toEqual([
      { name: "mill.fabswarm.eth", simulated: false },
      { name: "sim.fabswarm.eth", simulated: true },
    ]);
  });

  it("falls back to 0 instead of failing when the API is down, so the page chrome still renders", async () => {
    const down = {
      ...fakeApi(),
      events: async () => {
        throw new ApiUnavailable("http://api.test", new Error("refused"));
      },
    };
    expect(await createLoaders(down, cfg).loadShell()).toEqual({ lastSeq: 0, down: true, manufacturers: [] });
  });

  it("also renders the chrome when another program answers at the API's address (404s without the API's code)", async () => {
    const other = (async () => Response.json({ type: "error" }, { status: 404 })) as typeof fetch;
    const api = createApi({ apiUrl: "http://localhost:8787" }, other);
    expect(await createLoaders(api, cfg).loadShell()).toEqual({ lastSeq: 0, down: true, manufacturers: [] });
    await expect(createLoaders(api, cfg).loadBoard()).rejects.toBeInstanceOf(ApiUnavailable);
  });

  it("also renders the chrome when another web server answers 200 with HTML", async () => {
    const html = (async () => new Response("<!doctype html><p>some other app</p>", { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
    const api = createApi({ apiUrl: "http://localhost:8787" }, html);
    expect(await createLoaders(api, cfg).loadShell()).toEqual({ lastSeq: 0, down: true, manufacturers: [] });
  });
});
