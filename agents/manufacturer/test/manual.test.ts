// --machine manual: the operator makes the board; the agent hands out the fab files and records the photo of the finished board
// as PrintDone. Covered here: the CLI, the machine on its own (files out, photo in, only a finished JPEG/PNG, stop), and the whole
// paid print through the real manufacturer app.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterAll, describe, expect, test } from "vitest";
import { decodeHeader, encodeHeader, hashBytes, HEADERS, LedgerVerifier, type FilesPort, type Hex, type PaymentRequired } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { createManufacturer } from "../src/app.ts";
import { CliError, parseCli } from "../src/cli.ts";
import { jobDir, manualMachine } from "../src/manual.ts";
import { setup } from "./harness.ts";

const KEY = `0x${"ab".repeat(32)}`;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const dirs: string[] = [];
const tmp = async () => { const d = await mkdtemp(join(tmpdir(), "fabswarm-manual-")); dirs.push(d); return d; };
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

function memFiles() {
  const stored = new Map<string, Uint8Array>();
  const files: FilesPort = { put: async (b) => (stored.set(hashBytes(b), b), hashBytes(b)), get: async (h) => stored.get(h)! };
  return { files, stored };
}
// A sleep that runs `onTick(n)` on the n-th poll, so a test can drop the photo in between looks.
const ticking = (onTick: (n: number) => Promise<void>) => { let n = 0; return async () => { n += 1; await onTick(n); }; };

describe("parseCli: --machine manual", () => {
  test("needs no machine config; the folder comes from PCBX_MANUAL_DIR, else <data dir>/manual", () => {
    const a = parseCli(["--name", "mill.fabswarm.eth", "--machine", "manual"], { PCBX_AGENT_KEY: KEY, PCBX_MANUAL_DIR: "/srv/manual" });
    expect(a.machine).toEqual({ kind: "manual", dir: "/srv/manual" });
    expect(a.simulate).toBe(false);
    expect(a.journalFile).toBeDefined(); // a real board needs the print journal, like any machine
    const b = parseCli(["--name", "mill.fabswarm.eth", "--machine", "manual"], { PCBX_AGENT_KEY: KEY, PCBX_DATA_DIR: "/var/fab" });
    expect(b.machine).toEqual({ kind: "manual", dir: join("/var/fab", "manual") });
  });
  test("refuses --cheat and --simulate with it, and still refuses unknown machines", () => {
    expect(() => parseCli(["--name", "a.b", "--machine", "manual", "--cheat"], { PCBX_AGENT_KEY: KEY })).toThrow(/--cheat/);
    expect(() => parseCli(["--name", "a.b", "--machine", "manual", "--simulate"], { PCBX_AGENT_KEY: KEY })).toThrow(CliError);
    expect(() => parseCli(["--name", "a.b", "--machine", "laser"], { PCBX_AGENT_KEY: KEY })).toThrow(/grbl.*manual.*marlin/);
  });
});

describe("manualMachine", () => {
  const fab = [{ name: "board-B_Cu.gbr", bytes: new TextEncoder().encode("G04 copper*") }, { name: "board.drl", bytes: new TextEncoder().encode("M48") }];

  test("writes the fab files and a README, waits for a FINISHED photo, stores it and returns its hash", async () => {
    const dir = await tmp();
    const { files, stored } = memFiles();
    const phases: string[] = [];
    const here = jobDir(dir, 7);
    const sleep = ticking(async (n) => {
      if (n === 1) {
        expect(await readFile(join(here, "board-B_Cu.gbr"), "utf8")).toBe("G04 copper*");
        expect(await readFile(join(here, "README.txt"), "utf8")).toMatch(/photo\.jpg/);
      }
      if (n === 2) await writeFile(join(here, "photo.jpg"), JPEG.slice(0, 4)); // a copy in progress
      if (n === 3) await writeFile(join(here, "photo.jpg"), JPEG); // finished: the size changes once more, then holds
    });
    const m = manualMachine({ dir, files, pollMs: 0, sleep, log: () => {} });
    const hash = await m.print(fab, { jobId: 7, onProgress: (p) => phases.push(p.phase) });
    expect(hash).toBe(hashBytes(JPEG));
    expect(stored.get(hash)).toEqual(JPEG); // the full photo, never the half-copied one
    expect(phases).toEqual(["waiting for the operator's photo", "photo"]);
  });

  test("a file that is not a JPEG or PNG is refused, not recorded", async () => {
    const dir = await tmp();
    const { files, stored } = memFiles();
    const sleep = ticking(async (n) => { if (n === 1) await writeFile(join(jobDir(dir, 8), "photo.png"), "not an image"); });
    const m = manualMachine({ dir, files, pollMs: 0, sleep, log: () => {} });
    await expect(m.print(fab, { jobId: 8 })).rejects.toThrow(/not a JPEG or PNG/);
    expect(stored.size).toBe(0);
  });

  test("stop() while waiting ends the wait with an error and records nothing", async () => {
    const dir = await tmp();
    const ac = new AbortController();
    const sleep = ticking(async (n) => { if (n === 2) ac.abort(); });
    const m = manualMachine({ dir, files: memFiles().files, pollMs: 0, sleep, log: () => {} });
    await expect(m.print(fab, { jobId: 9, signal: ac.signal })).rejects.toThrow(/stopped while waiting/);
  });

  test("takePhoto (after a restart) only waits for the photo: nothing is written or made again", async () => {
    const dir = await tmp();
    const here = jobDir(dir, 10);
    const sleep = ticking(async (n) => { if (n === 1) { await mkdir(here, { recursive: true }); await writeFile(join(here, "photo.jpg"), JPEG); } });
    const m = manualMachine({ dir, files: memFiles().files, pollMs: 0, sleep, log: () => {} });
    expect(await m.takePhoto!({ jobId: 10 })).toBe(hashBytes(JPEG));
    await expect(readFile(join(here, "README.txt"))).rejects.toThrow();
  });
});

describe("the manufacturer with --machine manual", () => {
  test("a paid print hands out the exported fab files; PrintDone carries the hash of the operator's photo", async () => {
    const s = await setup();
    const dir = await tmp();
    let ready: (() => void) | undefined;
    const filesOut = new Promise<void>((r) => (ready = r));
    const sleep = ticking(async () => { ready?.(); await new Promise((r) => setTimeout(r, 5)); });
    const machine = manualMachine({ dir, files: s.files, pollMs: 0, sleep, log: () => {} });
    const m = createManufacturer({ ...s.cfg, simulate: false }, { ...s.m.deps, claims: new MemoryClaims(), machine, paymentVerifier: new LedgerVerifier("http://api.test", s.api.fetch) });
    const post = (headers: Record<string, string> = {}) => m.app.request("/print", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jobId: s.jobId }) });
    const first = await post();
    expect(first.status).toBe(402);
    const paymentRef = await s.payFor(decodeHeader<PaymentRequired>(first.headers.get(HEADERS.required)!));
    expect((await post({ [HEADERS.signature]: encodeHeader({ paymentRef }) })).status).toBe(200);

    await filesOut; // the agent is now waiting for the operator
    const here = jobDir(dir, s.jobId);
    // the exact exported bytes: each file's sha256 is the one in the fab manifest the agent built
    const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
    for (const f of s.fab.files) expect(sha(await readFile(join(here, f.name)))).toBe(f.sha256);
    expect((await s.board.getJob(s.jobId)).prints.map((p) => p.type)).toEqual(["PrintStarted"]); // not done before the photo

    await writeFile(join(here, "photo.jpg"), JPEG); // the operator's photo of the finished board
    await m.settled();
    const done = (await s.board.getJob(s.jobId)).prints.find((p) => p.type === "PrintDone")!;
    expect(done.ref).toBe(hashBytes(JPEG));
    expect(await s.files.get(done.ref as Hex)).toEqual(JPEG);
  });
});
