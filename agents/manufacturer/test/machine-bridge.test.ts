// The bridge connects a machine whose progress callback is fixed at construction (like @fabswarm/machine's GrblMachine) to the
// per-print context the manufacturer passes. It works for any such machine; the test uses the real GrblMachine on a fake port
// and a fake camera only because that is the machine package that exists.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { decodeHeader, encodeHeader, hashBytes, HEADERS, LedgerVerifier, type PaymentRequired } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { GrblMachine, parseMachineConfig, type ArmPort, type CommandRunner } from "@fabswarm/machine";
import { FakeGrbl } from "@fabswarm/machine/testing";
import { createManufacturer, type Machine, type MachineProgress } from "../src/app.ts";
import { PrintJournal } from "../src/journal.ts";
import { progressBridge } from "../src/machine-bridge.ts";
import { PHOTO } from "./fake-machine.ts";
import { setup } from "./harness.ts";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const GOOD = ["G21", "G90", "S10000", "G0 Z2", "M3", "G0 X10 Y10", "G1 Z-0.05 F100", "G1 X40 Y10", "G0 Z2", "M5", "M2"].join("\n");
const armed: ArmPort = { check: async () => ({ armed: true, reason: "armed", ageMs: 1 }), waitUntilArmed: async () => {} };
let tmp: string;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "fabswarm-bridge-"));
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe("progressBridge", () => {
  test("progress goes to the context of the print that is running, and to nobody between prints", async () => {
    const b = progressBridge();
    const got: string[] = [];
    const inner: Machine = { print: async (_f, ctx) => (b.onProgress({ phase: "planning" }), b.onProgress({ phase: "photo" }), ctx.onProgress?.({ phase: "direct" }), PHOTO) };
    const m = b.wrap(inner);
    await m.print([], { jobId: 1, onProgress: (p) => got.push(`a:${p.phase}`) });
    b.onProgress({ phase: "stray" });
    await m.print([], { jobId: 2, onProgress: (p) => got.push(`b:${p.phase}`) });
    // the inner machine here also calls ctx.onProgress itself: the bridge passes the context through untouched
    expect(got).toEqual(["a:planning", "a:photo", "a:direct", "b:planning", "b:photo", "b:direct"]);
  });

  test("two prints started together run one after the other, each with its own progress", async () => {
    const b = progressBridge();
    const log: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inner: Machine = {
      print: async (_f, ctx) => {
        log.push(`start ${ctx.jobId}`);
        b.onProgress({ phase: `p${ctx.jobId}` });
        if (ctx.jobId === 1) await gate;
        log.push(`end ${ctx.jobId}`);
        return PHOTO;
      },
    };
    const m = b.wrap(inner);
    const seen: Record<number, string[]> = { 1: [], 2: [] };
    const p1 = m.print([], { jobId: 1, onProgress: (p) => seen[1]!.push(p.phase) });
    const p2 = m.print([], { jobId: 2, onProgress: (p) => seen[2]!.push(p.phase) });
    await new Promise((r) => setTimeout(r, 10));
    expect(log).toEqual(["start 1"]);
    release();
    await Promise.all([p1, p2]);
    expect(log).toEqual(["start 1", "end 1", "start 2", "end 2"]);
    expect(seen).toEqual({ 1: ["p1"], 2: ["p2"] });
  });

  test("a failing print is passed on and does not wedge the queue; takePhoto only exists when the inner machine has one", async () => {
    const b = progressBridge();
    const m = b.wrap({ print: async (_f, ctx) => { if (ctx.jobId === 1) throw new Error("boom"); return PHOTO; } });
    await expect(m.print([], { jobId: 1 })).rejects.toThrow("boom");
    expect(await m.print([], { jobId: 2 })).toBe(PHOTO);
    expect(m.takePhoto).toBeUndefined();
    const withPhoto = b.wrap({ print: async () => PHOTO, takePhoto: async (ctx) => (b.onProgress({ phase: "photo" }), (ctx.jobId === 3 ? PHOTO : PHOTO)) });
    const phases: string[] = [];
    expect(await withPhoto.takePhoto!({ jobId: 3, onProgress: (p: MachineProgress) => phases.push(p.phase) })).toBe(PHOTO);
    expect(phases).toEqual(["photo"]);
  });
});

describe("manufacturer + bridge + a real driver on a fake port", () => {
  test("the status shows the driver's progress; the journal says milled on disk at the moment the photo is taken; the board gets the photo", async () => {
    const s = await setup();
    const journalPath = join(tmp, "j.json");
    const journal = PrintJournal.open(journalPath);
    journal.markLegacyScanned();
    const bridge = progressBridge();
    const cfg = parseMachineConfig({ serial: { device: "/dev/ttyFAKE0" }, photo: { retryDelayMs: 0 } });
    const runner: CommandRunner = async (_c, _a, o) => {
      await mkdir(join(o.cwd, "out"), { recursive: true });
      await writeFile(join(o.cwd, "out", "back.ngc"), GOOD);
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    let atPhoto: string | undefined;
    let statusAtPhoto: unknown;
    let statusFn: () => Promise<unknown> = async () => undefined;
    const driver = new GrblMachine(cfg, {
      files: s.files, runner, arm: armed, sleep: async () => {}, onProgress: bridge.onProgress,
      grbl: { statusIntervalMs: 0, finishPollMs: 1, gatePollMs: 1, holdSettleMs: 20, resetTimeoutMs: 100, silenceTimeoutMs: 500 },
      openTransport: async () => new FakeGrbl(),
      capture: async () => {
        atPhoto = PrintJournal.open(journalPath).get(s.jobId)?.state; // read back from the file itself
        statusAtPhoto = await statusFn();
        return JPEG;
      },
    });
    const m = createManufacturer({ ...s.cfg, simulate: false }, { ...s.m.deps, claims: new MemoryClaims(), machine: bridge.wrap(driver), journal, paymentVerifier: new LedgerVerifier("http://api.test", s.api.fetch) });
    statusFn = async () => (await m.app.request(`/print/${s.jobId}/status`)).json();
    const post = (headers: Record<string, string> = {}) => m.app.request("/print", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jobId: s.jobId }) });
    const q = await post();
    const paymentRef = await s.payFor(decodeHeader<PaymentRequired>(q.headers.get(HEADERS.required)!));
    expect((await post({ [HEADERS.signature]: encodeHeader({ paymentRef }) })).status).toBe(200);
    await m.settled();
    expect(atPhoto).toBe("milled");
    expect(statusAtPhoto).toMatchObject({ jobId: s.jobId, state: "milled", progress: { phase: "photo", opCount: 1 } });
    expect(await statusFn()).toMatchObject({ state: "done", progress: { phase: "done" } });
    const done = (await s.board.getJob(s.jobId)).prints.find((p) => p.type === "PrintDone")!;
    expect(done.ref).toBe(hashBytes(JPEG));
    expect(PrintJournal.open(journalPath).get(s.jobId)).toMatchObject({ state: "done", photoHash: hashBytes(JPEG) });
  });
});
