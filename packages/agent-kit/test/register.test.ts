// register_agent end to end: a NEW manufacturer joins the market with one MCP tool call (nobody seeds it), and a client
// agent then finds it, gets its quote and verifies it against the rate card the newcomer signed.
import { afterAll, describe, expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { LedgerVerifier, MILL_CARD, MILL_RULES, type Hex } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { createManufacturer } from "@fabswarm/manufacturer";
import { getQuotes } from "../src/client.ts";
import type { KitCtx } from "../src/ctx.ts";
import { createServer } from "../src/server.ts";
import { API_URL, cleanup, MILL_PRICE, setup, tmpDir } from "./harness.ts";

afterAll(cleanup);

const KEY_FAB2: Hex = `0x${"33".repeat(32)}`;
const KEY_OTHER: Hex = `0x${"44".repeat(32)}`;
const FAB2_URL = "http://localhost:8793";

async function mcp(ctx: KitCtx) {
  const server = createServer(ctx);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    const text = r.content.map((c) => c.text).join("\n");
    return { isError: r.isError === true, text, json: () => JSON.parse(text) as any };
  };
}

const fab2Args = { label: "fab2", role: "manufacturer", context: "A second honest mill that joined by itself", endpoint: FAB2_URL, rules: MILL_RULES, rateCard: MILL_CARD };

describe("register_agent", () => {
  test("a new manufacturer registers with one tool call; a client then gets its quote and verifies it (ok)", async () => {
    const s = await setup();
    const fab2 = s.ctx(KEY_FAB2);
    const me = fab2.account.address.toLowerCase();

    const r = await (await mcp(fab2))("register_agent", fab2Args);
    expect(r.isError, r.text).toBe(false);
    expect(r.json()).toMatchObject({ name: "fab2.fabswarm.eth", address: me, role: "manufacturer", created: true, visibleToClients: true });
    expect(await s.registry.getAddress("fab2.fabswarm.eth")).toBe(me);
    expect(await s.registry.getText("fab2.fabswarm.eth", "eth.fabswarm.hedera-account")).toBe(me);
    expect(JSON.parse((await s.registry.getText("fabswarm.eth", "eth.fabswarm.manufacturers"))!)).toContain("fab2.fabswarm.eth");

    // the newcomer's own service, answering at the endpoint it registered; it reads its card and payee from the registry
    const app = createManufacturer(
      { name: "fab2.fabswarm.eth", address: me as Hex, cheat: 1, simulate: true, printSeconds: 5 },
      {
        board: s.board, registry: s.registry, files: s.files, paymentVerifier: new LedgerVerifier(API_URL, s.api.fetch), claims: new MemoryClaims(),
        runPipeline: async () => ({ code: 1, stdout: new Uint8Array(), stderr: "not used", timedOut: false }), image: "fabswarm-pipeline:test",
        sleep: () => new Promise<void>(() => {}), timeoutMs: 5000, workDir: tmpDir("fabswarm-fab2-"),
      },
    );
    s.intercept = (url, init, next) => (new URL(url).origin === FAB2_URL ? Promise.resolve(app.app.request(url, init)) : next(url, init));

    const { jobId } = await s.finalizedJob();
    const quotes = await getQuotes(s.client, jobId);
    expect(quotes.map((q) => q.manufacturer)).toEqual(["mill.fabswarm.eth", "sim.fabswarm.eth", "fab2.fabswarm.eth"]);
    const q = quotes.find((x) => x.manufacturer === "fab2.fabswarm.eth")!;
    expect(q.verdict).toEqual({ ok: true, expected: MILL_PRICE, reasons: [], issues: [] });
    expect(q.req!.payTo.toLowerCase()).toBe(me);
  });

  test("another key cannot take the name; a manufacturer without a rate card is refused before anything is sent", async () => {
    const s = await setup();
    expect((await (await mcp(s.ctx(KEY_FAB2)))("register_agent", fab2Args)).isError).toBe(false);

    const taken = await (await mcp(s.ctx(KEY_OTHER)))("register_agent", { ...fab2Args, rateCard: { ...MILL_CARD, perHole: 0 } });
    expect(taken.isError).toBe(true);
    expect(taken.text).toMatch(/NAME_TAKEN/);
    expect(taken.text).toMatch(/Pick another label/);

    let sent = false;
    s.intercept = (url, init, next) => {
      if (url.endsWith("/registry/register")) sent = true;
      return next(url, init);
    };
    const { rateCard: _c, ...noCard } = fab2Args;
    const bad = await (await mcp(s.ctx(KEY_OTHER)))("register_agent", { ...noCard, label: "fab3" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/must publish its rateCard/);
    expect(sent).toBe(false);
  });

  test("the owner changes its prices with a second call: a new rate card version", async () => {
    const s = await setup();
    const call = await mcp(s.ctx(KEY_FAB2));
    await call("register_agent", fab2Args);
    s.api.clock.t += 1; // the kit's clock signs signedAt; the next registration must be newer
    const r = await call("register_agent", { ...fab2Args, rateCard: { ...MILL_CARD, perHole: MILL_CARD.perHole + 100 } });
    expect(r.isError, r.text).toBe(false);
    expect(r.json().created).toBe(false);
    expect(await s.registry.currentBlock("fab2.fabswarm.eth", "eth.fabswarm.pcb.ratecard")).toBe(2);
  });
});
