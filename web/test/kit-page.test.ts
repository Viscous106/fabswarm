// The /kit page lists every tool the kit's MCP server registers, and its note on the public market names the ones that write (refused there).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("../app/kit/page.tsx", import.meta.url), "utf8");
const server = readFileSync(new URL("../../packages/agent-kit/src/server.ts", import.meta.url), "utf8");
const tools = [...(server.match(/export const TOOL_NAMES = \[([\s\S]*?)\] as const/)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!);

describe("/kit page", () => {
  it("reads the kit's tool list (sanity: the server still exports it, register_agent included)", () => {
    expect(tools.length).toBeGreaterThanOrEqual(13);
    expect(tools).toContain("register_agent");
  });
  it("lists every tool the server registers", () => {
    for (const t of tools) expect(page, t).toContain(`["${t}",`);
  });
  it("says register_agent writes to the API, so it is refused on the read-only public market", () => {
    const note = page.slice(page.indexOf("What works against this public market"), page.indexOf("</header>"));
    expect(note).toContain("register_agent");
  });
});
