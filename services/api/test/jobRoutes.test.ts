import { describe, expect, test } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { commitment, hashJson, quoteLogDigest, type Address, type Hex } from "@fabswarm/core";
import { appendEvent } from "../src/events.ts";
import { makeApi, VERIFIER } from "./helpers.ts";

const CLIENT: Address = "0x00000000000000000000000000000000000000c1";
const D1: Address = "0x00000000000000000000000000000000000000d1";
const H = (b: string) => `0x${b.repeat(32)}` as Hex;
const job = { client: CLIENT, draftHash: H("aa"), rulesHash: H("bb"), bounty: 5, commitDl: 1100, revealDl: 1200, scoreDl: 1300 };

const JobViewShape = z.object({
  jobId: z.number(), client: z.string(), bounty: z.number(), draftHash: z.string(), rulesHash: z.string(),
  commitDl: z.number(), revealDl: z.number(), scoreDl: z.number(),
  state: z.enum(["Commit", "Reveal", "Scoring", "Finalized", "Refunded", "Printing", "Done"]),
  commits: z.array(z.string()),
  reveals: z.array(z.object({ designer: z.string(), layoutHash: z.string(), order: z.number() })),
  scores: z.array(z.object({ designer: z.string(), pass: z.boolean(), areaMm2: z.number(), reportHash: z.string() })),
  winner: z.string().nullable(),
  prints: z.array(z.object({ type: z.enum(["PrintStarted", "PrintDone"]), manufacturer: z.string(), ref: z.string() })),
});

async function posted() {
  const api = makeApi({ t0: 1000 });
  api.ledger.faucet(CLIENT, 100);
  const res = await api.json("/jobs", job);
  expect(res.status).toBe(200);
  const { jobId } = (await res.json()) as { jobId: number };
  return { ...api, jobId };
}

describe("job routes", () => {
  test("POST /jobs creates a job; GET /jobs/:id returns a JobView", async () => {
    const { app, jobId } = await posted();
    const view = JobViewShape.parse(await (await app.request(`/jobs/${jobId}`)).json());
    expect(view).toMatchObject({ jobId, state: "Commit", bounty: 5 });
  });

  test("a board rule broken over HTTP is 409 with its code", async () => {
    const api = await posted();
    api.clock.t = 1100;
    const res = await api.json(`/jobs/${api.jobId}/commit`, { designer: D1, commitment: H("ff") });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "COMMIT_CLOSED" });
  });

  test("an unknown job is 404 NO_JOB", async () => {
    const { app } = makeApi();
    const res = await app.request("/jobs/99");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: "NO_JOB" });
  });

  test("job ids are plain decimal: /jobs/0x1 is 400, not job 1", async () => {
    const { app } = await posted();
    for (const id of ["0x1", "1e0", "01", "-1"]) expect((await app.request(`/jobs/${id}`)).status).toBe(400);
  });

  test("a malformed body is 400 BAD_REQUEST", async () => {
    const { json } = makeApi();
    for (const bad of [{ ...job, draftHash: "0xAB" }, { ...job, bounty: "5" }, { ...job, client: "nobody" }]) {
      const res = await json("/jobs", bad);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ code: "BAD_REQUEST" });
    }
  });

  test("an area that would not fit the contract's uint32 is 400", async () => {
    const api = await posted();
    const res = await api.json(`/jobs/${api.jobId}/score`, { designer: D1, pass: true, areaMm2: 2 ** 32, reportHash: H("33"), verifier: VERIFIER });
    expect(res.status).toBe(400);
  });

  test("the full flow works over HTTP: commit, reveal, score, finalize, printing, done", async () => {
    const api = await posted();
    const id = api.jobId;
    const salt = H("01");
    expect((await api.json(`/jobs/${id}/commit`, { designer: D1, commitment: commitment(id, D1, H("11"), salt) })).status).toBe(200);
    api.clock.t = 1150;
    expect((await api.json(`/jobs/${id}/reveal`, { designer: D1, layoutHash: H("11"), salt })).status).toBe(200);
    expect((await api.json(`/jobs/${id}/score`, { designer: D1, pass: true, areaMm2: 812, reportHash: H("33"), verifier: VERIFIER })).status).toBe(200);
    api.clock.t = 1300;
    const fin = await api.json(`/jobs/${id}/finalize`, { caller: CLIENT });
    expect(await fin.json()).toMatchObject({ winner: D1 });
    expect((await api.json(`/jobs/${id}/printing`, { manufacturer: D1, paymentRef: "L-7" })).status).toBe(200);
    expect((await api.json(`/jobs/${id}/done`, { manufacturer: D1, photoHash: H("44") })).status).toBe(200);
    expect(JobViewShape.parse(await (await api.app.request(`/jobs/${id}`)).json()).state).toBe("Done");
  });

  test("GET /jobs lists jobs newest first", async () => {
    const api = await posted();
    await api.json("/jobs", job);
    const list = z.array(JobViewShape).parse(await (await api.app.request("/jobs")).json());
    expect(list.map((j) => j.jobId)).toEqual([2, 1]);
  });
});

describe("the event log", () => {
  test("GET /events?since=N returns the events after N", async () => {
    const { app } = await posted();
    const all = (await (await app.request("/events?since=0")).json()) as { seq: number; type: string }[];
    expect(all.map((e) => e.type)).toEqual(["Payment", "Payment", "JobPosted"]); // faucet, bounty, job
    const after = (await (await app.request(`/events?since=${all[1]!.seq}`)).json()) as { type: string }[];
    expect(after.map((e) => e.type)).toEqual(["JobPosted"]);
  });

  test("GET /events/stream is server-sent events that replay from ?since", async () => {
    const { app } = await posted();
    const res = await app.request("/events/stream?since=0");
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    const reader = res.body!.getReader();
    let text = "";
    while (!text.includes("JobPosted")) text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    expect(text).toMatch(/event: Payment/);
    expect(text).toMatch(/event: JobPosted/);
  });

  test("GET /events/stream sends its first line at once even when the client is up to date (no 15 s silence)", async () => {
    const { app } = await posted();
    const all = (await (await app.request("/events?since=0")).json()) as { seq: number }[];
    const res = await app.request(`/events/stream?since=${all.at(-1)!.seq}`); // nothing new to replay
    const reader = res.body!.getReader();
    const first = await Promise.race([
      reader.read().then((r) => new TextDecoder().decode(r.value)),
      new Promise<string>((r) => setTimeout(() => r("TIMEOUT"), 1000)),
    ]);
    await reader.cancel();
    expect(first).toMatch(/event: ping/);
  });

  test("the log pages at 1000 (limit up to 5000) and the stream replays every page, then live events", async () => {
    const { app, db } = await posted(); // 3 events so far
    for (let i = 0; i < 1100; i++) appendEvent(db, "QuoteLog", 1, { i });
    const page1 = (await (await app.request("/events?since=0")).json()) as { seq: number }[];
    expect(page1).toHaveLength(1000);
    const page2 = (await (await app.request(`/events?since=${page1.at(-1)!.seq}`)).json()) as { seq: number }[];
    expect(page2).toHaveLength(103);
    expect(((await (await app.request("/events?since=0&limit=5000")).json()) as unknown[]).length).toBe(1103);
    expect((await app.request("/events?since=0&limit=5001")).status).toBe(400);

    const res = await app.request("/events/stream?since=0");
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    const readUntil = async (marker: string) => {
      while (!text.includes(marker)) text += dec.decode((await reader.read()).value);
    };
    await readUntil("id: 1103\n");
    appendEvent(db, "QuoteLog", 1, { live: true });
    await readUntil("id: 1104\n");
    await reader.cancel();
    expect(text.match(/^id: /gm)).toHaveLength(1104);
  });
});

describe("signed quote logs", () => {
  const agent = privateKeyToAccount(`0x${"42".repeat(32)}`);
  const signer = agent.address.toLowerCase() as Address;
  const entry = { jobId: 1, manufacturer: "sim.fabswarm.eth", ok: false, amount: "54348000", expected: 38820000, reasons: ["AMOUNT"], signer, ts: 1700000000 };
  const sign = (e: typeof entry) => agent.signMessage({ message: { raw: quoteLogDigest(e) } });
  const lastEvent = async (app: ReturnType<typeof makeApi>["app"]) =>
    ((await (await app.request("/events?since=0")).json()) as { type: string; jobId: number; data: Record<string, unknown> }[]).at(-1);

  test("a correctly signed log is stored as a QuoteLog event that carries its signature, so anyone can re-verify it", async () => {
    const { json, app } = await posted();
    const signature = await sign(entry);
    expect((await json("/logs/quote", { ...entry, signature })).status).toBe(200);
    expect(await lastEvent(app)).toMatchObject({ type: "QuoteLog", jobId: 1, data: { ...entry, signature } });
  });

  test("a log changed after signing is 401 BAD_SIGNATURE", async () => {
    const { json } = await posted();
    const signature = await sign(entry);
    const res = await json("/logs/quote", { ...entry, ok: true, signature });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ code: "BAD_SIGNATURE" });
  });

  test("a signature over the bare entry (no type tag) is not accepted", async () => {
    const { json } = await posted();
    const signature = await agent.signMessage({ message: { raw: hashJson(entry) } });
    expect((await json("/logs/quote", { ...entry, signature })).status).toBe(401);
  });

  test("the same signed log cannot be posted twice", async () => {
    const { json } = await posted();
    const signature = await sign(entry);
    expect((await json("/logs/quote", { ...entry, signature })).status).toBe(200);
    const again = await json("/logs/quote", { ...entry, signature });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ code: "DUPLICATE_LOG" });
  });

  test("a log for a job that does not exist is 404 NO_JOB", async () => {
    const { json } = await posted();
    const e = { ...entry, jobId: 99 };
    const res = await json("/logs/quote", { ...e, signature: await sign(e) });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: "NO_JOB" });
  });

  test("a checksummed signer is 400: addresses inside signed objects are lowercase", async () => {
    const { json } = await posted();
    const res = await json("/logs/quote", { ...entry, signer: agent.address, signature: await sign(entry) });
    expect(res.status).toBe(400);
  });
});
