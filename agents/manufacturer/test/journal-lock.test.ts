// One agent per journal file: two processes sharing one would each keep their own in-memory copy and overwrite each other's
// writes, so a `started` entry could vanish and its board be cut again after a restart.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { JournalError, PrintJournal } from "../src/journal.ts";

const journalUrl = pathToFileURL(join(import.meta.dirname, "..", "src", "journal.ts")).href;
let dir: string;
const children: ChildProcess[] = [];
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "fabswarm-journal-lock-"));
});
afterEach(() => {
  for (const c of children.splice(0)) c.kill("SIGKILL");
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const script = (file: string, then: string) =>
  `import { PrintJournal } from ${JSON.stringify(journalUrl)}; PrintJournal.open(${JSON.stringify(file)}); console.log("ready"); ${then}`;

// A second process that has the journal open and stays alive until killed.
async function holder(file: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["--input-type=module", "-e", script(file, "process.stdin.resume();")], { stdio: ["pipe", "pipe", "pipe"] });
  children.push(child);
  let err = "";
  child.stderr!.on("data", (b: Buffer) => (err += b.toString()));
  await new Promise<void>((resolve, reject) => {
    child.stdout!.on("data", (b: Buffer) => /ready/.test(b.toString()) && resolve());
    child.once("exit", (code) => reject(new Error(`holder exited ${code}: ${err}`)));
  });
  return child;
}

describe("the journal lock", () => {
  test("a second live process cannot open the journal: a JournalError that names the file, and the first process is unharmed", async () => {
    const file = join(dir, "a.json");
    const a = await holder(file);
    let err: unknown;
    try {
      PrintJournal.open(file);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(JournalError);
    expect((err as JournalError).code).toBe("LOCKED");
    expect((err as JournalError).message).toContain(file);
    expect((err as JournalError).message).toContain(String(a.pid));
    expect(a.exitCode).toBeNull();
  }, 20_000);

  test("after the holder is killed (kill -9) its lock is stale and the journal opens again, with its contents", async () => {
    const file = join(dir, "b.json");
    const a = await holder(file);
    a.kill("SIGKILL");
    await new Promise((r) => a.once("exit", r));
    expect(PrintJournal.open(file).get(1)).toBeUndefined();
  }, 20_000);

  test("a lock left by a dead pid, or with garbage in it, is taken over", async () => {
    const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
    const file = join(dir, "c.json");
    await writeFile(`${file}.lock`, `${dead.stdout}\n`);
    PrintJournal.open(file);
    const file2 = join(dir, "d.json");
    await writeFile(`${file2}.lock`, "not a pid");
    PrintJournal.open(file2);
  });

  test("the same process may open the same journal again (a restarted manufacturer object in one process)", () => {
    const file = join(dir, "e.json");
    const first = PrintJournal.open(file);
    first.started(4);
    expect(PrintJournal.open(file).get(4)).toMatchObject({ state: "started" });
  });

  test("the lock is released when the process exits, and it holds the owner's pid", async () => {
    const file = join(dir, "f.json");
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script(file, 'console.log("pid " + process.pid);')], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(existsSync(`${file}.lock`)).toBe(false);
    const holderChild = await holder(join(dir, "g.json"));
    expect((await readFile(join(dir, "g.json.lock"), "utf8")).trim()).toBe(String(holderChild.pid));
  }, 20_000);

  test("an in-memory journal takes no lock", () => {
    PrintJournal.open(null);
    PrintJournal.open(null);
  });
});

describe("a journal file that cannot be read for another reason than not existing", () => {
  test("is a JournalError with a clear message (not a raw errno stack), and nothing is created or run", async () => {
    // a directory where the file should be: reading it fails with EISDIR on every platform
    const asDir = join(dir, "isdir.json");
    await (await import("node:fs/promises")).mkdir(asDir);
    let err: unknown;
    try {
      PrintJournal.open(asDir);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(JournalError);
    expect((err as JournalError).code).toBe("READ_FAILED");
    expect((err as JournalError).message).toContain(asDir);
    expect((err as JournalError).message).toMatch(/cannot read the print journal/);
  });
});
