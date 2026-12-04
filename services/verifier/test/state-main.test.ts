// main.ts with PCBX_VERIFIER_STATE_FILE: the real main.ts as a child process (no chain, no API needed to start).
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const KEY = `0x${"11".repeat(32)}`;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fabswarm-state-main-"));
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });

async function start(over: Record<string, string>): Promise<{ out: string; exitCode: number | null; health: number; stop(): Promise<void> }> {
  const port = await freePort();
  const env = { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot, PCBX_AGENT_KEY: KEY, PCBX_API_URL: "http://127.0.0.1:1", PORT: String(port), ...over };
  const child: ChildProcess = spawn(process.execPath, [main], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout!.on("data", (d: Buffer) => (out += d));
  child.stderr!.on("data", (d: Buffer) => (out += d));
  const stop = () => new Promise<void>((r) => { if (child.exitCode !== null) return r(); child.once("exit", () => r()); child.kill("SIGTERM"); });
  for (let i = 0; i < 200 && !/listening/.test(out) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
  const health = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.status).catch(() => 0);
  return { out, exitCode: child.exitCode, health, stop };
}

describe("verifier main.ts state file", () => {
  test("with a state file it starts, says where the state is, and creates the file", async () => {
    const file = join(dir, "state.json");
    const r = await start({ PCBX_VERIFIER_STATE_FILE: file });
    try {
      expect(r.health).toBe(200);
      expect(r.out).toContain(`state: ${file}`);
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ v: 1, runs: {}, claims: {} });
    } finally {
      await r.stop();
    }
  });

  test("with a corrupt state file it refuses to start with a clear message and leaves the file as it was", async () => {
    const file = join(dir, "state.json");
    await writeFile(file, "{ truncated");
    const r = await start({ PCBX_VERIFIER_STATE_FILE: file });
    try {
      expect(r.exitCode).toBe(1);
      expect(r.health).toBe(0);
      expect(r.out).toContain(file);
      expect(r.out).toMatch(/corrupt/);
      expect(r.out).toMatch(/refusing to start/);
      expect(r.out).not.toContain(KEY);
      expect(await readFile(file, "utf8")).toBe("{ truncated");
    } finally {
      await r.stop();
    }
  });

  test("without PCBX_VERIFIER_STATE_FILE (or empty) it starts in memory and writes no file", async () => {
    const r = await start({ PCBX_VERIFIER_STATE_FILE: "  " });
    try {
      expect(r.health).toBe(200);
      expect(r.out).not.toContain("state:");
    } finally {
      await r.stop();
    }
  });
});
