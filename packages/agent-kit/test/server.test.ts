import { afterAll, describe, expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, TOOL_NAMES } from "../src/server.ts";
import type { KitCtx } from "../src/ctx.ts";
import { cleanup, DRAFT, DURATIONS, KEY_CLIENT, MILL_PRICE, setup } from "./harness.ts";

afterAll(cleanup);

const HLD_CLIENT_TOOLS = ["doctor", "budget_status", "post_job", "job_status", "get_quotes", "pay_and_print", "print_status"];
const HLD_DESIGNER_TOOLS = ["list_open_jobs", "get_job", "commit_layout", "reveal_layout", "request_verification"];

async function connect(ctx: KitCtx) {
  const server = createServer(ctx);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
    const text = r.content.map((c) => c.text).join("\n");
    return { isError: r.isError === true, text, json: () => JSON.parse(text) as any };
  };
  return { client, server, call };
}

describe("tool registration", () => {
  test("registers the 7 client tools of HLD 11.6, the 5 designer tools of W10, register_agent, rate_job and release_print, each with a description and an input schema", async () => {
    const s = await setup();
    const { client } = await connect(s.client);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...HLD_CLIENT_TOOLS, ...HLD_DESIGNER_TOOLS, "register_agent", "rate_job", "release_print"].sort());
    expect([...TOOL_NAMES].sort()).toEqual(tools.map((t) => t.name).sort());
    for (const t of tools) {
      expect(t.description, t.name).toBeTruthy();
      expect(t.inputSchema.type, t.name).toBe("object");
    }
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(Object.keys(byName.post_job!.inputSchema.properties!).sort()).toEqual(["bountyHbar", "draft", "durations"]);
    expect(byName.post_job!.inputSchema.required).toEqual(expect.arrayContaining(["draft", "bountyHbar", "durations"]));
    expect(Object.keys(byName.pay_and_print!.inputSchema.properties!).sort()).toEqual(["jobId", "manufacturer"]);
    expect(Object.keys(byName.commit_layout!.inputSchema.properties!).sort()).toEqual(["jobId", "layoutPath"]);
    expect(Object.keys(byName.rate_job!.inputSchema.properties!).sort()).toEqual(["designerScore", "jobId", "manufacturer", "manufacturerScore"]);
    expect(byName.pay_and_print!.annotations?.destructiveHint).toBe(true);
    expect(byName.job_status!.annotations?.readOnlyHint).toBe(true);
  });

  test("the instructions carry the workflow and the sentence 'Never pay an unverified quote.'", async () => {
    const s = await setup();
    const { client } = await connect(s.client);
    const text = client.getInstructions()!;
    expect(text).toContain("Never pay an unverified quote.");
    for (const word of ["post_job", "get_quotes", "pay_and_print", "rate_job", "release_print", "effectiveAmount", "list_open_jobs", "commit_layout", "reveal_layout", "request_verification", "ask the human"]) {
      expect(text, word).toContain(word);
    }
  });
});

describe("tool calls end to end (client <-> server in memory)", () => {
  test("budget_status and doctor answer JSON text", async () => {
    const s = await setup();
    const { call } = await connect(s.client);
    const b = await call("budget_status");
    expect(b.isError).toBe(false);
    expect(b.json().policy.maxPerBoard).toBe(200_000_000);
    const d = await call("doctor");
    expect(d.json().ok).toBe(true);
  });

  test("post_job takes HBAR, posts the job, and returns jobId and the rules used", async () => {
    const s = await setup();
    const { call } = await connect(s.client);
    const r = await call("post_job", { draft: DRAFT, bountyHbar: 3, durations: DURATIONS });
    expect(r.isError, r.text).toBe(false);
    const out = r.json();
    expect(out.jobId).toBe(1);
    expect(out.rules.maxWidth).toBe(8000);
    expect((await s.board.getJob(1)).bounty).toBe(300_000_000);
  });

  test("the whole client story: get_quotes shows the cheater, pay_and_print refuses it (isError) and pays the mill", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const { call } = await connect(s.client);
    const q = await call("get_quotes", { jobId });
    expect(q.isError).toBe(false);
    const quotes = q.json() as { manufacturer: string; amount: string; verdict: { ok: boolean; reasons: string[] } }[];
    expect(quotes.map((x) => [x.manufacturer, x.verdict.ok, x.verdict.reasons])).toEqual([["mill.fabswarm.eth", true, []], ["sim.fabswarm.eth", false, ["AMOUNT"]]]);

    const refused = await call("pay_and_print", { jobId, manufacturer: "sim.fabswarm.eth" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/unverified quote/);
    expect(s.transfers()).toBe(0);

    const paid = await call("pay_and_print", { jobId, manufacturer: "mill.fabswarm.eth" });
    expect(paid.isError, paid.text).toBe(false);
    expect(paid.json()).toMatchObject({ amount: MILL_PRICE, status: "printing" });
    expect(s.transfers()).toBe(1);

    const status = await call("print_status", { jobId });
    expect(status.json()).toMatchObject({ state: "Printing", printStarted: true });
    const js = await call("job_status", { jobId });
    expect(js.json().state).toBe("Printing");
  });

  test("a budget refusal reaches the model as an error telling it to ask the human", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const { call } = await connect(s.ctx(KEY_CLIENT, { policy: { maxPerBoard: 10_000_000 } }));
    const r = await call("pay_and_print", { jobId, manufacturer: "mill.fabswarm.eth" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/ask the human/);
  });

  test("tool failures come back as MCP errors with the message, and the server keeps serving", async () => {
    const s = await setup();
    const { call } = await connect(s.client);
    const bad = await call("job_status", { jobId: 77 });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/NO_JOB/);
    const stillThere = await call("budget_status");
    expect(stillThere.isError).toBe(false);
  });

  test("bad input is an error, not a crash", async () => {
    const s = await setup();
    const { call, client } = await connect(s.client);
    const r = await call("job_status", { jobId: "not a number" }).catch((e: Error) => ({ isError: true, text: String(e.message) }));
    expect(r.isError).toBe(true);
    const r2 = await call("post_job", { draft: { nope: 1 }, bountyHbar: -1, durations: DURATIONS }).catch((e: Error) => ({ isError: true, text: String(e.message) }));
    expect(r2.isError).toBe(true);
    expect((await client.listTools()).tools.length).toBe(15);
  });

  test("the designer story through MCP: list, get, commit, reveal, request_verification", async () => {
    const s = await setup();
    const { jobId } = await (async () => ({ jobId: (await (await connect(s.client)).call("post_job", { draft: DRAFT, bountyHbar: 3, durations: DURATIONS })).json().jobId as number }))();
    const { call } = await connect(s.designer);
    const open = await call("list_open_jobs");
    expect(open.json().map((j: { jobId: number }) => j.jobId)).toEqual([jobId]);
    const got = await call("get_job", { jobId });
    expect(got.json().draft.title).toBe(DRAFT.title);
    const path = s.writeTmp("a.kicad_pcb", "(kicad_pcb mcp)");
    const c = await call("commit_layout", { jobId, layoutPath: path });
    expect(c.isError, c.text).toBe(false);
    const early = await call("reveal_layout", { jobId });
    expect(early.isError).toBe(true); // still in the commit phase
    s.api.clock.t = 1090;
    const r = await call("reveal_layout", { jobId });
    expect(r.isError, r.text).toBe(false);
    const v = await call("request_verification", { jobId });
    expect(v.isError, v.text).toBe(false);
    expect(v.json().report.pass).toBe(true);
    expect(v.json().reportHash).toMatch(/^0x[0-9a-f]{64}$/);
  });

  test("a thrown non-Error value still becomes an MCP error", async () => {
    const s = await setup();
    const ctx = s.client;
    ctx.ports.board.getJob = () => Promise.reject("just a string");
    const { call } = await connect(ctx);
    const r = await call("job_status", { jobId: 1 });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/just a string/);
  });
});
