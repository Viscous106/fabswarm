import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import { acquireHomeLock, HomeLockedError } from "../src/lock.ts";
import { commitLayout, createCtx, doctor, payAndPrint, postJob } from "../src/index.ts";
import { cleanup, DRAFT, DURATIONS, KEY_CLIENT, KEY_DESIGNER, setup, tmpDir } from "./harness.ts";

afterAll(cleanup);
const lockModule = pathToFileURL(fileURLToPath(new URL("../src/lock.ts", import.meta.url))).href;
const children: ChildProcess[] = [];
afterAll(() => children.forEach((c) => c.kill()));

// A separate process that takes the lock and keeps it until it is killed.
async function holder(home: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["--input-type=module", "-e", `import { acquireHomeLock } from ${JSON.stringify(lockModule)}; acquireHomeLock(${JSON.stringify(home)}); console.log("locked"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.stdout!.on("data", (d: Buffer) => d.toString().includes("locked") && resolve());
    child.on("exit", (code) => reject(new Error(`holder exited ${code}`)));
  });
  return child;
}

describe("the home lock", () => {
  test("takes a lock file holding our pid, and taking it again from the same process is fine", () => {
    const home = join(tmpDir(), "kit");
    acquireHomeLock(home);
    expect(readFileSync(join(home, "kit.lock"), "utf8").trim()).toBe(String(process.pid));
    expect(() => acquireHomeLock(home)).not.toThrow();
  });

  test("a second LIVE process is refused with an error naming the home and PCBX_KIT_HOME", async () => {
    const home = tmpDir();
    const child = await holder(home);
    let err: unknown;
    try {
      acquireHomeLock(home);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(HomeLockedError);
    expect((err as Error).message).toContain(home);
    expect((err as Error).message).toContain("PCBX_KIT_HOME");
    expect((err as Error).message).toContain(String(child.pid));
  });

  test("a lock left by a dead process is stale and is taken over", () => {
    const home = tmpDir();
    const dead = spawnSync(process.execPath, ["-e", ""]);
    writeFileSync(join(home, "kit.lock"), `${dead.pid}\n`);
    expect(() => acquireHomeLock(home)).not.toThrow();
    expect(readFileSync(join(home, "kit.lock"), "utf8").trim()).toBe(String(process.pid));
  });

  test("a lock file with garbage in it is treated as stale, not as a live owner", () => {
    const home = tmpDir();
    writeFileSync(join(home, "kit.lock"), "not a pid");
    expect(() => acquireHomeLock(home)).not.toThrow();
  });

  test("the lock is released when the process exits", () => {
    const home = tmpDir();
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import { acquireHomeLock } from ${JSON.stringify(lockModule)}; acquireHomeLock(${JSON.stringify(home)});`]);
    expect(r.status).toBe(0);
    expect(existsSync(join(home, "kit.lock"))).toBe(false);
  });

  test("two kit processes on one home: the second one's ctx reports the problem instead of crashing, and refuses to spend or commit", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const home = tmpDir();
    await holder(home);
    const second = createCtx({ apiUrl: "http://api.test", key: KEY_CLIENT, home, fetch: s.fetch, now: () => s.api.clock.t });
    expect(second.budget.fault).toBeInstanceOf(HomeLockedError);
    const d = await doctor(second);
    const st = d.checks.find((c) => c.name === "state")!;
    expect(st.ok).toBe(false);
    expect(st.detail).toContain(home);
    expect(st.detail).toContain("PCBX_KIT_HOME");
    await expect(payAndPrint(second, jobId, "mill.fabswarm.eth")).rejects.toThrow(/PCBX_KIT_HOME/);
    expect(s.transfers()).toBe(0);
  });

  test("inside one process the newest ctx on a home owns it: the older one refuses instead of writing a stale state over it (reviewer probe p2)", async () => {
    const s = await setup();
    const home = tmpDir();
    const older = s.ctx(KEY_DESIGNER, { home });
    const id = (await postJob(s.client, DRAFT, 100_000_000, DURATIONS)).jobId;
    const newer = s.ctx(KEY_DESIGNER, { home });
    expect(older.budget.fault?.message).toMatch(/superseded/);
    expect(newer.budget.fault).toBeNull();
    await expect(commitLayout(older, id, s.writeTmp("a.kicad_pcb", "(kicad_pcb A)"))).rejects.toThrow(/superseded/);
    expect((await s.board.getJob(id)).commits).toEqual([]);
    await commitLayout(newer, id, s.writeTmp("a.kicad_pcb", "(kicad_pcb A)"));
    const salts = JSON.parse(readFileSync(join(home, "state.json"), "utf8")).salts as Record<string, string>;
    expect(Object.entries(salts).find(([k]) => k.startsWith(`${id}@`))?.[1]).toMatch(/^0x[0-9a-f]{64}$/);
    expect((await doctor(older)).checks.find((c) => c.name === "state")!.ok).toBe(false);
  });
});
