// On-chain ratings in the kit: get_quotes shows each manufacturer's rating and the price weighed by it, and rate_job lets the
// job's client rate the manufacturer that printed and the winning designer. The in-memory harness has no chain, so the
// Ratings contract is a fake with the contract's rules (only the client, only a finalized job, the designer must be the
// winner, once per job and role, weighted by the bounty); the real contract runs in adapter-evm's ratings.test.ts on anvil.
import { afterAll, describe, expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { effectivePrice, type Address, type JobBoardPort, type RatingRole, type RatingScore, type RatingsPort } from "@fabswarm/core";
import { getQuotes, payAndPrint } from "../src/client.ts";
import { rateJob } from "../src/rate.ts";
import { createServer } from "../src/server.ts";
import type { KitCtx } from "../src/ctx.ts";
import { cleanup, D1, MILL, MILL_PRICE, SIM, SIM_QUOTED, setup } from "./harness.ts";

afterAll(cleanup);

class CodedError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`the Ratings contract refused: ${code}`);
    this.code = code;
  }
}

// The contract's rules over the harness's board.
class FakeRatings implements RatingsPort {
  scores = new Map<string, RatingScore>();
  rated = new Map<string, Address>();
  sent: { from: Address; jobId: number; subject: Address; role: RatingRole; score: number }[] = [];
  private readonly board: JobBoardPort;
  constructor(board: JobBoardPort) {
    this.board = board;
  }
  async scoreOf(subject: Address, role: RatingRole): Promise<RatingScore> {
    return this.scores.get(`${subject.toLowerCase()}:${role}`) ?? { count: 0, sum: 0, weight: 0n, weightedSum: 0n };
  }
  async rate(r: { from: Address; jobId: number; subject: Address; role: RatingRole; score: number }): Promise<string> {
    if (r.score < 1 || r.score > 5) throw new CodedError("BAD_SCORE");
    const j = await this.board.getJob(r.jobId);
    if (r.from.toLowerCase() !== j.client.toLowerCase()) throw new CodedError("NOT_CLIENT");
    if (!["Finalized", "Printing", "Done"].includes(j.state)) throw new CodedError("NOT_FINALIZED");
    if (r.role === "designer" && r.subject.toLowerCase() !== j.winner?.toLowerCase()) throw new CodedError("NOT_WINNER");
    if (this.rated.has(`${r.jobId}:${r.role}`)) throw new CodedError("ALREADY_RATED");
    this.rated.set(`${r.jobId}:${r.role}`, r.subject);
    this.add(r.subject, r.role, r.score, BigInt(j.bounty));
    this.sent.push(r);
    return `0x${String(this.sent.length).padStart(64, "0")}`;
  }
  add(subject: Address, role: RatingRole, score: number, bounty: bigint): void {
    const k = `${subject.toLowerCase()}:${role}`;
    const s = this.scores.get(k) ?? { count: 0, sum: 0, weight: 0n, weightedSum: 0n };
    this.scores.set(k, { count: s.count + 1, sum: s.sum + score, weight: s.weight + bounty, weightedSum: s.weightedSum + BigInt(score) * bounty });
  }
}

async function ratedSetup() {
  const s = await setup();
  s.api.registry.setText("mill.fabswarm.eth", "addr", MILL);
  s.api.registry.setText("sim.fabswarm.eth", "addr", SIM);
  const ratings = new FakeRatings(s.board);
  const client: KitCtx = { ...s.client, ratings };
  return { s, ratings, client };
}

describe("get_quotes with ratings", () => {
  test("without a ratings port every entry has rating null and effectiveAmount equal to the quote", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const quotes = await getQuotes(s.client, jobId);
    expect(quotes.map((q) => [q.manufacturer, q.rating, q.effectiveAmount])).toEqual([
      ["mill.fabswarm.eth", null, MILL_PRICE],
      ["sim.fabswarm.eth", null, SIM_QUOTED],
    ]);
  });

  test("each manufacturer's on-chain record is read by its registry address and weighs its price; unrated counts as neutral", async () => {
    const { s, ratings, client } = await ratedSetup();
    ratings.add(MILL, "manufacturer", 5, 300_000_000n);
    ratings.add(MILL, "manufacturer", 4, 100_000_000n);
    const { jobId } = await s.finalizedJob(client);
    const quotes = await getQuotes(client, jobId);
    const mill = quotes.find((q) => q.manufacturer === "mill.fabswarm.eth")!;
    const sim = quotes.find((q) => q.manufacturer === "sim.fabswarm.eth")!;
    expect(mill.rating).toEqual({ average: 4.75, count: 2 });
    expect(mill.effectiveAmount).toBeCloseTo(MILL_PRICE * (1 - 0.2 * 1.75 / 4));
    expect(mill.effectiveAmount).toBe(effectivePrice(MILL_PRICE, await ratings.scoreOf(MILL, "manufacturer")));
    expect(sim.rating).toEqual({ average: null, count: 0 });
    expect(sim.effectiveAmount).toBe(SIM_QUOTED);
    expect(sim.verdict?.ok).toBe(false); // the rating changes the order of verified quotes, never a verdict
  });

  test("a rating that cannot be read is reported, not fatal: rating null, effectiveAmount neutral", async () => {
    const { s, client } = await ratedSetup();
    const broken: KitCtx = { ...client, ratings: { scoreOf: async () => { throw new Error("relay down"); }, rate: async () => "x" } };
    const { jobId } = await s.finalizedJob(broken);
    const mill = (await getQuotes(broken, jobId)).find((q) => q.manufacturer === "mill.fabswarm.eth")!;
    expect(mill.rating).toBeNull();
    expect(mill.ratingError).toMatch(/relay down/);
    expect(mill.effectiveAmount).toBe(MILL_PRICE);
  });
});

describe("rateJob", () => {
  test("after the print started: rates the mill and the winner once; a second call is ALREADY_RATED for both", async () => {
    const { s, ratings, client } = await ratedSetup();
    const { jobId } = await s.finalizedJob(client);
    await payAndPrint(client, jobId, "mill.fabswarm.eth");
    const r = await rateJob(client, { jobId, manufacturer: "mill.fabswarm.eth", manufacturerScore: 5, designerScore: 4 });
    expect(r.manufacturer).toMatchObject({ name: "mill.fabswarm.eth", subject: MILL, score: 5 });
    expect(r.manufacturer.tx).toMatch(/^0x/);
    expect(r.designer).toMatchObject({ subject: D1.toLowerCase(), score: 4 });
    expect(r.designer.tx).toMatch(/^0x/);
    expect(await ratings.scoreOf(MILL, "manufacturer")).toEqual({ count: 1, sum: 5, weight: 300_000_000n, weightedSum: 1_500_000_000n });
    const again = await rateJob(client, { jobId, manufacturer: "mill.fabswarm.eth", manufacturerScore: 1, designerScore: 1 }).catch((e) => e);
    expect(again).toMatchObject({ code: "ALREADY_RATED" });
    expect(again.message).toMatch(/manufacturer ALREADY_RATED.*designer ALREADY_RATED/);
  });

  test("a manufacturer that did not start this job's print is NO_PRINT (nothing sent for it); the designer is still rated", async () => {
    const { s, ratings, client } = await ratedSetup();
    const { jobId } = await s.finalizedJob(client);
    await payAndPrint(client, jobId, "mill.fabswarm.eth");
    const r = await rateJob(client, { jobId, manufacturer: "sim.fabswarm.eth", manufacturerScore: 5, designerScore: 5 });
    expect(r.manufacturer).toMatchObject({ refused: "NO_PRINT" });
    expect(r.designer.tx).toBeDefined();
    expect(ratings.sent.map((x) => x.role)).toEqual(["designer"]);
  });

  test("refused before anything is sent: no ratings port, a job not finalized, a caller that is not the client, a bad score", async () => {
    const { s, ratings, client } = await ratedSetup();
    await expect(rateJob(s.client, { jobId: 1, manufacturer: "mill.fabswarm.eth", manufacturerScore: 5, designerScore: 5 })).rejects.toMatchObject({ code: "NO_RATINGS" });
    const { jobId } = await s.finalizedJob(client);
    await expect(rateJob(client, { jobId, manufacturer: "mill.fabswarm.eth", manufacturerScore: 6, designerScore: 5 })).rejects.toMatchObject({ code: "BAD_SCORE" });
    await expect(rateJob({ ...s.designer, ratings }, { jobId, manufacturer: "mill.fabswarm.eth", manufacturerScore: 5, designerScore: 5 })).rejects.toMatchObject({ code: "NOT_CLIENT" });
    const open = await (await import("../src/client.ts")).postJob(client, (await import("./harness.ts")).DRAFT, 100_000_000, { commitMin: 1, revealMin: 1, scoreMin: 1 });
    await expect(rateJob(client, { jobId: open.jobId, manufacturer: "mill.fabswarm.eth", manufacturerScore: 5, designerScore: 5 })).rejects.toMatchObject({ code: "NOT_FINALIZED" });
    expect(ratings.sent).toEqual([]);
  });
});

describe("rate_job over MCP", () => {
  test("rates through the tool, and a repeat comes back as an MCP error carrying the contract's code", async () => {
    const { s, client } = await ratedSetup();
    const { jobId } = await s.finalizedJob(client);
    await payAndPrint(client, jobId, "mill.fabswarm.eth");
    const [a, b] = InMemoryTransport.createLinkedPair();
    const mcp = new Client({ name: "test", version: "0" });
    await Promise.all([createServer(client).connect(a), mcp.connect(b)]);
    const call = async (args: Record<string, unknown>) => (await mcp.callTool({ name: "rate_job", arguments: args })) as { isError?: boolean; content: { text: string }[] };
    const ok = await call({ jobId, manufacturer: "mill.fabswarm.eth", manufacturerScore: 5, designerScore: 5 });
    expect(ok.isError, ok.content[0]!.text).not.toBe(true);
    expect(JSON.parse(ok.content[0]!.text).manufacturer.tx).toMatch(/^0x/);
    const again = await call({ jobId, manufacturer: "mill.fabswarm.eth", manufacturerScore: 5, designerScore: 5 });
    expect(again.isError).toBe(true);
    expect(again.content[0]!.text).toMatch(/ALREADY_RATED/);
    const next = await s.finalizedJob(client); // the next client sees the first job's rating when it compares quotes
    const q = (await mcp.callTool({ name: "get_quotes", arguments: { jobId: next.jobId } })) as { content: { text: string }[] };
    expect(JSON.parse(q.content[0]!.text).find((x: { manufacturer: string }) => x.manufacturer === "mill.fabswarm.eth").rating).toEqual({ average: 5, count: 1 });
  });
});
