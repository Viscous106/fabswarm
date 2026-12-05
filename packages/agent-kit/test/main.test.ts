// The real thing: the kit as a child process speaking MCP over stdio, the way `claude mcp add` runs it.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { cleanup, tmpDir } from "./harness.ts";

afterAll(cleanup);
const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));

describe("stdio", () => {
  test("lists the 13 tools, answers a local tool, turns an unreachable API into a tool error, and stays up", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath, args: [main],
      env: { PCBX_AGENT_KEY: `0x${"11".repeat(32)}`, PCBX_KIT_HOME: join(tmpDir(), "kit"), PCBX_API_URL: "http://127.0.0.1:1", PCBX_BUDGET: '{"maxPerBoard":123}' },
      stderr: "pipe",
    });
    const client = new Client({ name: "stdio-test", version: "0" });
    await client.connect(transport);
    try {
      expect(client.getInstructions()).toContain("Never pay an unverified quote.");
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(13);
      const b = (await client.callTool({ name: "budget_status", arguments: {} })) as { isError?: boolean; content: { text: string }[] };
      expect(b.isError).not.toBe(true);
      expect(JSON.parse(b.content[0]!.text).policy.maxPerBoard).toBe(123);
      const bad = (await client.callTool({ name: "job_status", arguments: { jobId: 1 } })) as { isError?: boolean; content: { text: string }[] };
      expect(bad.isError).toBe(true);
      expect(bad.content[0]!.text.length).toBeGreaterThan(0);
      const again = (await client.callTool({ name: "budget_status", arguments: {} })) as { isError?: boolean };
      expect(again.isError).not.toBe(true);
    } finally {
      await client.close();
    }
  }, 30_000);
});
