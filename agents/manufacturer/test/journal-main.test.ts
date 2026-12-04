import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "fabswarm-journal-main-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("main.ts --machine with a print journal that cannot be read", () => {
  test("refuses to start (exit 1, a message, no stack trace) and leaves the file untouched for the operator", async () => {
    const config = join(dir, "machine.json");
    await writeFile(config, JSON.stringify({ serial: { device: "/dev/ttyUSB0" } }));
    const journal = join(dir, "journal.json");
    await writeFile(journal, "{ half a journal");
    const r = spawnSync(process.execPath, [main, "--name", "mill.fabswarm.eth", "--machine", "grbl"], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PCBX_AGENT_KEY: `0x${"ab".repeat(32)}`, PCBX_MACHINE_CONFIG: config, PCBX_JOURNAL_FILE: journal, PCBX_API_URL: "http://127.0.0.1:9" },
      encoding: "utf8", timeout: 20_000,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/print journal/);
    expect(r.stderr).not.toMatch(/at .*\.ts:\d+/);
    expect(r.stdout).not.toMatch(/listening/);
    expect(await readFile(journal, "utf8")).toBe("{ half a journal");
  });
});
