// Real-machine safety: the machine is told which job it prints, a journal records how far the board got, resume() decides from the
// journal, and GET /print/:jobId/status shows it. Everything here uses a scripted machine; the simulated flow is in print.test.ts.
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi, type MockInstance } from "vitest";
import { decodeHeader, encodeHeader, HEADERS, LedgerVerifier, type PaymentRequired } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { createManufacturer, type Machine } from "../src/app.ts";
import { JournalError, PrintJournal } from "../src/journal.ts";
import { FakeMachine, PHOTO } from "./fake-machine.ts";
import { MILL, setup } from "./harness.ts";

let tmp: string;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "fabswarm-safety-"));
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});
let errors: MockInstance<typeof console.error>;
beforeEach(() => {
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errors.mockRestore());
const logged = () => errors.mock.calls.map((c) => c.map(String).join(" ")).join("\n");

// A journal whose named methods are replaced; everything else (and the state) is the real journal's.
type Overrides = Partial<Record<"started" | "milled" | "done", (...args: never[]) => void>>;
function stub(j: PrintJournal, o: Overrides): PrintJournal {
  return new Proxy(j, {
    get(t, k) {
      if (k in o) return o[k as keyof Overrides];
      const v = Reflect.get(t, k, t) as unknown;
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

async function rig(over: { machine?: Machine; journal?: PrintJournal; scanned?: boolean; wrapBoard?: (b: Awaited<ReturnType<typeof setup>>["board"]) => Awaited<ReturnType<typeof setup>>["board"] } = {}) {
  const s = await setup();
  const journal = over.journal ?? PrintJournal.open(null);
  if (over.scanned !== false) journal.markLegacyScanned(); // resume() has been through the older prints
  const machine = over.machine ?? new FakeMachine();
  const deps = {
    ...s.m.deps, machine, journal, claims: new MemoryClaims(), paymentVerifier: new LedgerVerifier("http://api.test", s.api.fetch),
    ...(over.wrapBoard ? { board: over.wrapBoard(s.board) } : {}),
  };
  const make = (extra: Partial<typeof deps> = {}) => createManufacturer({ ...s.cfg, simulate: false }, { ...deps, claims: new MemoryClaims(), ...extra });
  const m = make();
  const post = (jobId: number, headers: Record<string, string> = {}, mm = m) =>
    mm.app.request("/print", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jobId }) });
  const pay = async (jobId = s.jobId, mm = m) => {
    const res = await post(jobId, {}, mm);
    expect(res.status).toBe(402);
    const paymentRef = await s.payFor(decodeHeader<PaymentRequired>(res.headers.get(HEADERS.required)!));
    return { res: await post(jobId, { [HEADERS.signature]: encodeHeader({ paymentRef }) }, mm), paymentRef };
  };
  const status = async (jobId: number, mm = m) => {
    const res = await mm.app.request(`/print/${jobId}/status`);
    return { code: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  // a job this manufacturer paid for and started before a "restart", with nothing else recorded
  const printing = async (jobId = s.jobId) => void (await s.board.markPrinting({ jobId, manufacturer: MILL, paymentRef: `L-${jobId}` }));
  return { s, journal, machine, m, make, post, pay, status, printing, deps };
}

describe("Machine interface: print(fab, ctx)", () => {
  test("the machine is told the job id, gets an abort signal and a progress hook", async () => {
    const r = await rig();
    expect((await r.pay()).res.status).toBe(200);
    await (r.machine as FakeMachine).reached(`planning:${r.s.jobId}`);
    await r.m.settled();
    const ctx = (r.machine as FakeMachine).prints[0]!.ctx;
    expect(ctx.jobId).toBe(r.s.jobId);
    expect(ctx.signal).toBeInstanceOf(AbortSignal);
    expect(ctx.signal!.aborted).toBe(false);
    expect(typeof ctx.onProgress).toBe("function");
  });

  test("stop() aborts the signal of every print in flight (graceful shutdown)", async () => {
    const machine = new FakeMachine();
    machine.holds.add(`printing:1`);
    const r = await rig({ machine });
    await r.pay();
    await machine.reached("printing:1");
    r.m.stop();
    expect(machine.prints[0]!.ctx.signal!.aborted).toBe(true);
    machine.release("printing:1");
    await r.m.settled();
  });

  test("an old one-argument machine, print(fab), still works: the print completes and the job is done", async () => {
    const calls: unknown[][] = [];
    const old: Machine = { print: async (...args: unknown[]) => (calls.push(args), PHOTO) };
    const r = await rig({ machine: old });
    expect((await r.pay()).res.status).toBe(200);
    await r.m.settled();
    expect(calls).toHaveLength(1);
    expect((await r.s.board.getJob(r.s.jobId)).prints.map((p) => p.type)).toEqual(["PrintStarted", "PrintDone"]);
    expect((await r.s.board.getJob(r.s.jobId)).prints[1]!.ref).toBe(PHOTO);
  });

  test("even for a machine that reports nothing, started is on record before it is called, so a crash while it prints is not 'never started'", async () => {
    const hold = new Promise<never>(() => {});
    const old: Machine = { print: async () => hold };
    const r = await rig({ machine: old });
    await r.pay();
    await new Promise((x) => setTimeout(x, 20));
    expect(r.journal.get(r.s.jobId)?.state).toBe("started"); // written before the machine was called
  });
});

describe("the journal while a real print runs", () => {
  test("started is written before the machine is called, milled the moment the cut is reported (before the photo), done with the photo's hash BEFORE the board is told", async () => {
    const path = join(tmp, "order.json");
    const journal = PrintJournal.open(path);
    const machine = new FakeMachine();
    const seen: string[] = [];
    const onDisk = (id: number) => (JSON.parse(readFileSync(path, "utf8")) as { jobs: Record<string, { state: string }> }).jobs[String(id)]?.state;
    machine.afterProgress = (stage, id) => seen.push(`${stage}:${journal.get(id)?.state}/${onDisk(id)}`);
    const r = await rig({ machine, journal });
    const real = r.s.board;
    const spy = Object.create(real) as typeof real;
    spy.markDone = async (p) => (seen.push(`markDone:${journal.get(p.jobId)?.state}:${journal.get(p.jobId)?.photoHash}`), real.markDone(p));
    const m = r.make({ board: spy });
    await r.pay(r.s.jobId, m);
    await m.settled();
    expect(seen).toEqual([
      "planning:started/started", "printing:started/started", // the machine never ran before `started` was on disk
      "photo:milled/milled", // milled was on disk by the time the machine moved on to the photo
      "done:milled/milled",
      `markDone:done:${PHOTO}`,
    ]);
    expect(journal.get(r.s.jobId)).toMatchObject({ state: "done", photoHash: PHOTO });
  });

  test("a machine that reports no progress still ends with milled and done journaled", async () => {
    const machine = new FakeMachine();
    machine.reportProgress = false;
    const r = await rig({ machine });
    await r.pay();
    await r.m.settled();
    expect(r.journal.get(r.s.jobId)).toMatchObject({ state: "done", photoHash: PHOTO });
    expect((await r.s.board.getJob(r.s.jobId)).state).toBe("Done");
  });

  test("a print that fails leaves the journal at started, the job on the board at Printing, and the retry of the same payment does NOT cut again", async () => {
    const machine = new FakeMachine();
    machine.fail = new Error("serial port gone");
    const r = await rig({ machine });
    const { paymentRef } = await r.pay();
    await r.m.settled();
    expect(r.journal.get(r.s.jobId)?.state).toBe("started");
    expect((await r.s.board.getJob(r.s.jobId)).state).toBe("Printing");
    expect(await r.status(r.s.jobId)).toMatchObject({ code: 200, body: { state: "failed", milled: false, error: "PRINT_FAILED" } });
    const retry = await r.post(r.s.jobId, { [HEADERS.signature]: encodeHeader({ paymentRef }) });
    expect(retry.status).toBe(200);
    await r.m.settled();
    expect(machine.prints).toHaveLength(1); // the board may be half cut: an operator decides
    expect((await r.status(r.s.jobId)).body).toMatchObject({ state: "failed", error: "PRINT_FAILED" });
    // a restart does not cut it again either
    expect(await r.make().resume()).toBe(0);
    expect(machine.prints).toHaveLength(1);
    expect(logged()).toMatch(/NOT restarting/);
  });

  test("if the journal cannot be written the machine is NEVER called (fail closed), and the status says so", async () => {
    const broken = stub(PrintJournal.open(null), {
      started: () => {
        throw new JournalError("WRITE_FAILED", "disk full");
      },
    });
    const r = await rig({ journal: broken });
    expect((await r.pay()).res.status).toBe(200);
    await r.m.settled();
    expect((r.machine as FakeMachine).prints).toHaveLength(0);
    expect(await r.status(r.s.jobId)).toMatchObject({ body: { state: "failed", error: "JOURNAL_FAILED" } });
    expect(logged()).toMatch(/journal/i);
  });

  test("if writing 'milled' fails it is logged loudly and retried when the machine returns; the print is not stopped", async () => {
    const journal = PrintJournal.open(null);
    let n = 0;
    const flaky = stub(journal, {
      milled: (id: number) => {
        if (n++ === 0) throw new JournalError("WRITE_FAILED", "disk full");
        journal.milled(id);
      },
    });
    const r = await rig({ journal: flaky });
    await r.pay();
    await r.m.settled();
    expect(logged()).toMatch(/milled/);
    expect(flaky.get(r.s.jobId)).toMatchObject({ state: "done", photoHash: PHOTO });
    expect((await r.s.board.getJob(r.s.jobId)).state).toBe("Done");
  });

  test("if the journal is broken for good the finished board is still marked done on the board (the photo exists), loudly", async () => {
    const fail = () => {
      throw new JournalError("WRITE_FAILED", "disk full");
    };
    const r = await rig({ journal: stub(PrintJournal.open(null), { milled: fail, done: fail }) });
    await r.pay();
    await r.m.settled();
    expect((await r.s.board.getJob(r.s.jobId)).state).toBe("Done");
    expect(logged()).toMatch(/journal/i);
  });

  test("if the board cannot be told, the photo hash stays in the journal and resume() later marks it done WITHOUT touching the machine", async () => {
    const r = await rig({
      wrapBoard: (real) => {
        const down = Object.create(real) as typeof real;
        down.markDone = async () => {
          throw new Error("rpc down");
        };
        return down;
      },
    });
    await r.pay();
    await r.m.settled();
    expect(r.journal.get(r.s.jobId)).toMatchObject({ state: "done", photoHash: PHOTO });
    expect(await r.status(r.s.jobId)).toMatchObject({ body: { state: "failed", error: "MARK_DONE_FAILED" } });
    expect((await r.s.board.getJob(r.s.jobId)).state).toBe("Printing");
    const restarted = r.make({ board: r.s.board }); // the board is reachable again
    expect(await restarted.resume()).toBe(1);
    await restarted.settled();
    const job = await r.s.board.getJob(r.s.jobId);
    expect(job.state).toBe("Done");
    expect(job.prints[1]).toEqual({ type: "PrintDone", manufacturer: MILL, ref: PHOTO });
    expect((r.machine as FakeMachine).prints).toHaveLength(1);
  });
});

describe("real machine: prints are queued, one board at a time", () => {
  test("the second paid job waits (queued) until the first has finished; the machine never runs two", async () => {
    const machine = new FakeMachine();
    const r = await rig({ machine });
    const second = await r.s.addFinalizedJob();
    machine.holds.add("printing:1");
    await r.pay(r.s.jobId);
    await r.pay(second.jobId);
    await machine.reached("printing:1");
    expect(await r.status(r.s.jobId)).toMatchObject({ body: { state: "printing" } });
    expect(await r.status(second.jobId)).toEqual({ code: 200, body: { jobId: second.jobId, state: "queued" } });
    expect(r.journal.get(second.jobId)).toBeUndefined(); // not started: a restart now would be safe to print it
    expect(machine.prints.map((p) => p.jobId)).toEqual([1]);
    machine.release("printing:1");
    await r.m.settled();
    expect(machine.prints.map((p) => p.jobId)).toEqual([1, second.jobId]);
    expect(machine.maxActive).toBe(1);
    expect((await r.status(second.jobId)).body.state).toBe("done");
  });
});

describe("resume() with a real machine decides from the journal", () => {
  const doneOnBoard = async (r: Awaited<ReturnType<typeof rig>>) => (await r.s.board.getJob(r.s.jobId)).state === "Done";

  test("no journal entry (the board never reached the machine) -> it prints, once", async () => {
    const r = await rig();
    await r.printing();
    const restarted = r.make();
    expect(await restarted.resume()).toBe(1);
    await restarted.settled();
    expect((r.machine as FakeMachine).prints.map((p) => p.jobId)).toEqual([r.s.jobId]);
    expect(await doneOnBoard(r)).toBe(true);
    expect(r.journal.get(r.s.jobId)?.state).toBe("done");
    expect(await r.make().resume()).toBe(0);
  });

  test("started -> NOT restarted: loud log, no machine call, the job stays Printing, status says an operator must look", async () => {
    const r = await rig();
    await r.printing();
    r.journal.started(r.s.jobId);
    const restarted = r.make();
    expect(await restarted.resume()).toBe(0);
    await restarted.settled();
    expect((r.machine as FakeMachine).prints).toEqual([]);
    expect((r.machine as FakeMachine).photos).toEqual([]);
    expect((await r.s.board.getJob(r.s.jobId)).state).toBe("Printing");
    expect(logged()).toMatch(new RegExp(`job ${r.s.jobId}.*NOT restarting`));
    expect(await r.status(r.s.jobId, restarted)).toMatchObject({ body: { state: "failed", milled: false, error: "NEEDS_OPERATOR" } });
  });

  test("milled and the machine can take a photo -> only the photo is taken (no second cut), then the job is marked done", async () => {
    const machine = new FakeMachine({ photo: true });
    const r = await rig({ machine });
    await r.printing();
    r.journal.started(r.s.jobId);
    r.journal.milled(r.s.jobId);
    const restarted = r.make();
    expect(await restarted.resume()).toBe(1);
    await restarted.settled();
    expect(machine.prints).toEqual([]);
    expect(machine.photos).toEqual([{ jobId: r.s.jobId }]);
    const job = await r.s.board.getJob(r.s.jobId);
    expect(job.prints[1]).toEqual({ type: "PrintDone", manufacturer: MILL, ref: PHOTO });
    expect(r.journal.get(r.s.jobId)).toMatchObject({ state: "done", photoHash: PHOTO });
  });

  test("milled and the machine cannot take a photo alone -> nothing is cut or guessed: loud log, the operator attaches the photo", async () => {
    const r = await rig(); // no photo()
    await r.printing();
    r.journal.started(r.s.jobId);
    r.journal.milled(r.s.jobId);
    const restarted = r.make();
    expect(await restarted.resume()).toBe(0);
    await restarted.settled();
    expect((r.machine as FakeMachine).prints).toEqual([]);
    expect((await r.s.board.getJob(r.s.jobId)).state).toBe("Printing");
    expect(logged()).toMatch(/milled/);
    expect(logged()).toMatch(/photo/);
    expect(await r.status(r.s.jobId, restarted)).toMatchObject({ body: { state: "failed", milled: true, error: "NEEDS_OPERATOR" } });
  });

  test("a photo that fails after resume leaves the job milled in the journal and Printing on the board, never re-milled", async () => {
    const machine = new FakeMachine({ photo: true });
    machine.takePhoto = async () => {
      throw new Error("camera unplugged");
    };
    const r = await rig({ machine });
    await r.printing();
    r.journal.started(r.s.jobId);
    r.journal.milled(r.s.jobId);
    const restarted = r.make();
    await restarted.resume();
    await restarted.settled();
    expect(r.journal.get(r.s.jobId)?.state).toBe("milled");
    expect(machine.prints).toEqual([]);
    expect(await r.status(r.s.jobId, restarted)).toMatchObject({ body: { state: "failed", milled: true, error: "PHOTO_FAILED" } });
  });

  test("done in the journal but Printing on the board (crash between the two) -> marked done with the journaled photo; the machine is not touched", async () => {
    const r = await rig();
    await r.printing();
    r.journal.started(r.s.jobId);
    r.journal.milled(r.s.jobId);
    r.journal.done(r.s.jobId, PHOTO);
    const restarted = r.make();
    expect(await restarted.resume()).toBe(1);
    await restarted.settled();
    expect((r.machine as FakeMachine).prints).toEqual([]);
    expect((await r.s.board.getJob(r.s.jobId)).prints[1]).toEqual({ type: "PrintDone", manufacturer: MILL, ref: PHOTO });
  });

  test("a job already Done on the board is left alone whatever the journal says", async () => {
    const r = await rig();
    await r.printing();
    await r.s.board.markDone({ jobId: r.s.jobId, manufacturer: MILL, photoHash: PHOTO });
    r.journal.started(r.s.jobId);
    expect(await r.make().resume()).toBe(0);
    expect(logged()).not.toMatch(/NOT restarting/);
  });

  test("a journal that was only just created cannot say a board was never cut: jobs already Printing are adopted as 'started' and refused, and stay refused on the next restart", async () => {
    const journal = PrintJournal.open(null);
    const r = await rig({ journal, scanned: false });
    await r.printing();
    expect(journal.legacyScanned).toBe(false);
    expect(await r.make().resume()).toBe(0);
    expect(journal.legacyScanned).toBe(true);
    expect(journal.get(r.s.jobId)?.state).toBe("started");
    expect((r.machine as FakeMachine).prints).toEqual([]);
    expect(logged()).toMatch(/journal/i);
    expect(await r.make().resume()).toBe(0); // second restart: still refused, the entry is now durable
    expect((r.machine as FakeMachine).prints).toEqual([]);
  });

  test("with nothing printing, the first resume() marks the journal as scanned; a failed scan does not", async () => {
    const journal = PrintJournal.open(null);
    const r = await rig({ journal, scanned: false });
    const broken = Object.create(r.s.board) as typeof r.s.board;
    broken.listJobs = async () => {
      throw new Error("rpc down");
    };
    await expect(r.make({ board: broken }).resume()).rejects.toThrow("rpc down");
    expect(journal.legacyScanned).toBe(false);
    expect(await r.make().resume()).toBe(0);
    expect(journal.legacyScanned).toBe(true);
  });

  test("several jobs: only the one that never reached the machine is printed", async () => {
    const r = await rig();
    const second = await r.s.addFinalizedJob();
    const third = await r.s.addFinalizedJob();
    await r.printing(r.s.jobId);
    await r.printing(second.jobId);
    await r.printing(third.jobId);
    r.journal.started(r.s.jobId);
    r.journal.started(second.jobId);
    r.journal.milled(second.jobId);
    const restarted = r.make();
    expect(await restarted.resume()).toBe(1);
    await restarted.settled();
    expect((r.machine as FakeMachine).prints.map((p) => p.jobId)).toEqual([third.jobId]);
  });

  test("the journal on disk survives the 'restart': a started job stays refused when reopened from the file", async () => {
    const path = join(tmp, "restart.json");
    const r = await rig({ journal: PrintJournal.open(path) });
    await r.printing();
    r.journal.started(r.s.jobId);
    const reopened = PrintJournal.open(path);
    const restarted = r.make({ journal: reopened });
    expect(await restarted.resume()).toBe(0);
    expect((r.machine as FakeMachine).prints).toEqual([]);
  });

  test("crash while the machine was cutting: the process 'dies' at the cut, the restart refuses; dies after the cut was reported, the restart only takes the photo", async () => {
    for (const diesAt of ["printing", "photo"] as const) {
      const machine = new FakeMachine({ photo: true });
      machine.holds.add(`${diesAt}:1`);
      const r = await rig({ machine });
      await r.pay();
      await machine.reached(`${diesAt}:1`); // the old process is stuck here forever
      const restarted = r.make({ machine: new FakeMachine({ photo: true }) });
      const fresh = (restarted.deps.machine as FakeMachine);
      expect(await restarted.resume()).toBe(diesAt === "photo" ? 1 : 0);
      await restarted.settled();
      expect(fresh.prints).toEqual([]); // never a second cut
      expect(fresh.photos).toHaveLength(diesAt === "photo" ? 1 : 0);
    }
  });
});

describe("GET /print/:jobId/status", () => {
  test("a job this manufacturer knows nothing about is 404 NO_PRINT; a bad id is 400", async () => {
    const r = await rig();
    expect(await r.status(99)).toEqual({ code: 404, body: { code: "NO_PRINT" } });
    for (const bad of ["abc", "0", "1.5", "-1", "99999999999999999999", "1e3"]) {
      const res = await r.m.app.request(`/print/${bad}/status`);
      expect(res.status, bad).toBe(400);
      expect(await res.json()).toEqual({ code: "BAD_REQUEST" });
    }
  });

  test("it needs no payment and no header", async () => {
    const r = await rig();
    await r.pay();
    const res = await r.m.app.request(`/print/${r.s.jobId}/status`);
    expect(res.status).toBe(200);
    expect(res.headers.get(HEADERS.required)).toBeNull();
    await r.m.settled();
  });

  test("it follows the print: printing (with the machine's progress), milled (once the cut is reported), done", async () => {
    const machine = new FakeMachine();
    machine.holds.add("printing:1");
    machine.holds.add("photo:1");
    const r = await rig({ machine });
    await r.pay();
    await machine.reached("printing:1");
    expect(await r.status(1)).toEqual({
      code: 200, body: { jobId: 1, state: "printing", progress: { phase: "printing", op: "back", opIndex: 0, opCount: 1, acked: 5, total: 10 } },
    });
    machine.release("printing:1");
    await machine.reached("photo:1");
    expect(await r.status(1)).toMatchObject({ body: { jobId: 1, state: "milled", progress: { phase: "photo", acked: 10, total: 10 } } });
    machine.release("photo:1");
    await r.m.settled();
    expect(await r.status(1)).toMatchObject({ body: { jobId: 1, state: "done" } });
  });

  test("what the machine reports is filtered: only the known fields, clipped, no extras and no payment reference", async () => {
    const machine = new FakeMachine();
    machine.holds.add("printing:1");
    machine.afterProgress = () => {};
    const r = await rig({ machine });
    const orig = machine.print.bind(machine);
    machine.print = async (fab, ctx) => {
      ctx.onProgress?.({ phase: "x".repeat(500), secret: "hunter2", acked: Number.NaN, total: 3 } as never);
      return orig(fab, { ...ctx, onProgress: undefined });
    };
    const { paymentRef } = await r.pay();
    await machine.reached("printing:1");
    const { body } = await r.status(1);
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/hunter2|secret/);
    expect(text).not.toContain(paymentRef);
    expect(Object.keys(body).sort()).toEqual(["jobId", "progress", "state"]);
    expect((body.progress as { phase: string }).phase.length).toBeLessThanOrEqual(32);
    expect(body.progress).not.toHaveProperty("acked"); // NaN is dropped
    machine.release("printing:1");
    await r.m.settled();
  });

  test("a job in the journal with no print running in this process says so: interrupted", async () => {
    const r = await rig();
    r.journal.started(5);
    expect(await r.status(5)).toEqual({ code: 200, body: { jobId: 5, state: "printing", interrupted: true } });
    r.journal.milled(5);
    expect(await r.status(5)).toEqual({ code: 200, body: { jobId: 5, state: "milled", interrupted: true } });
    r.journal.done(5, PHOTO);
    expect(await r.status(5)).toEqual({ code: 200, body: { jobId: 5, state: "done" } });
  });

  test("a failed print reports a code, never the error text", async () => {
    const machine = new FakeMachine();
    machine.fail = new Error("/dev/ttyUSB0: permission denied for key 0xabc");
    const r = await rig({ machine });
    await r.pay();
    await r.m.settled();
    const { body } = await r.status(r.s.jobId);
    expect(body).toMatchObject({ state: "failed", error: "PRINT_FAILED" });
    expect(JSON.stringify(body)).not.toMatch(/ttyUSB0|0xabc/);
  });

  test("a failure that carries a machine error code keeps that code (and only a code)", async () => {
    const machine = new FakeMachine();
    machine.fail = Object.assign(new Error("G1 X400 is outside the bed"), { code: "UNSAFE_TOOLPATH" });
    const r = await rig({ machine });
    await r.pay();
    await r.m.settled();
    expect((await r.status(r.s.jobId)).body).toMatchObject({ state: "failed", error: "UNSAFE_TOOLPATH" });
  });
});

describe("the simulated flow with the journal", () => {
  test("a simulated print is journaled and visible in the status; behaviour is otherwise as before", async () => {
    const s = await setup();
    await s.paid();
    const get = async () => (await (await s.m.app.request(`/print/${s.jobId}/status`)).json()) as Record<string, unknown>;
    expect(await get()).toMatchObject({ jobId: s.jobId, state: "printing" });
    await s.finish();
    expect(await get()).toMatchObject({ jobId: s.jobId, state: "done" });
    expect((await s.board.getJob(s.jobId)).state).toBe("Done");
  });

  test("a simulated resume re-runs every printing job whatever a leftover 'started' says (there is no board on a bed)", async () => {
    const s = await setup();
    s.m.deps.sleep = () => new Promise(() => {});
    await s.paid();
    const restarted = createManufacturer(s.cfg, { ...s.m.deps, sleep: async () => {}, claims: new MemoryClaims() });
    expect(await restarted.resume()).toBe(1);
    await restarted.settled();
    expect((await s.board.getJob(s.jobId)).state).toBe("Done");
  });
});

describe("a retry after an export that failed before the machine was reached", () => {
  test("the board was never started on the machine, so the same payment's retry prints it (once)", async () => {
    const r = await rig();
    let calls = 0;
    const real = r.m.deps.runPipeline;
    r.m.deps.runPipeline = async (a, o) => (++calls === 1 ? { code: 2, stdout: new Uint8Array(), stderr: "disk full", timedOut: false } : real(a, o));
    const failed = await r.pay();
    expect(failed.res.status).toBe(502);
    expect((r.machine as FakeMachine).prints).toEqual([]);
    const retry = await r.post(r.s.jobId, { [HEADERS.signature]: encodeHeader({ paymentRef: failed.paymentRef }) });
    expect(retry.status).toBe(200);
    await r.m.settled();
    expect((r.machine as FakeMachine).prints).toHaveLength(1);
    expect((await r.s.board.getJob(r.s.jobId)).state).toBe("Done");
  });

  test("but with a journal that has not yet been through the older prints it is refused, not guessed", async () => {
    const r = await rig({ scanned: false });
    let calls = 0;
    const real = r.m.deps.runPipeline;
    r.m.deps.runPipeline = async (a, o) => (++calls === 1 ? { code: 2, stdout: new Uint8Array(), stderr: "disk full", timedOut: false } : real(a, o));
    const failed = await r.pay();
    await r.post(r.s.jobId, { [HEADERS.signature]: encodeHeader({ paymentRef: failed.paymentRef }) });
    await r.m.settled();
    expect((r.machine as FakeMachine).prints).toEqual([]);
    expect(logged()).toMatch(/NOT restarting/);
  });
});

describe("the machine is only ever called after a FRESH `started` write", () => {
  test("race: resume() decides 'print' and is still exporting while a retry of the same payment prints, fails and stops; when the export finishes the board is NOT cut a second time", async () => {
    const machine = new FakeMachine();
    machine.fail = new Error("alarm: limit switch"); // the retry's cut stops part way
    const r = await rig({ machine });
    let calls = 0;
    let releaseExport!: () => void;
    const gate = new Promise<void>((x) => (releaseExport = x));
    const real = r.m.deps.runPipeline;
    r.m.deps.runPipeline = async (a, o) => {
      const n = ++calls;
      if (n === 1) return { code: 2, stdout: new Uint8Array(), stderr: "disk full", timedOut: false }; // the first POST: 502, nothing reached the machine
      if (n === 2) await gate; // resume()'s export is slow
      return real(a, o);
    };
    const failed = await r.pay();
    expect(failed.res.status).toBe(502);
    const resuming = r.m.resume(); // journal has no entry for the job: decides "print", then waits in the export
    await new Promise((x) => setTimeout(x, 30));
    expect(calls).toBe(2);
    const retry = await r.post(r.s.jobId, { [HEADERS.signature]: encodeHeader({ paymentRef: failed.paymentRef }) });
    expect(retry.status).toBe(200);
    await r.m.settled(); // the retry's print wrote `started`, cut part way and failed
    expect(machine.prints).toHaveLength(1);
    expect(r.journal.get(r.s.jobId)?.state).toBe("started");
    releaseExport();
    await resuming;
    await r.m.settled();
    expect(machine.prints).toHaveLength(1); // never a second cut
    expect(logged()).toMatch(/already in the print journal/);
    expect((await r.s.board.getJob(r.s.jobId)).state).toBe("Printing");
    expect(await r.status(r.s.jobId)).toMatchObject({ body: { state: "failed", error: "NEEDS_OPERATOR" } });
  });

  test("the photo-only and mark-done paths for already journaled jobs are untouched by that guard", async () => {
    const machine = new FakeMachine({ photo: true });
    const r = await rig({ machine });
    await r.printing();
    r.journal.started(r.s.jobId);
    r.journal.milled(r.s.jobId);
    const restarted = r.make();
    expect(await restarted.resume()).toBe(1);
    await restarted.settled();
    expect((await r.s.board.getJob(r.s.jobId)).state).toBe("Done");
    expect(machine.prints).toEqual([]);
  });
});

describe("a print that fails before any motion (#25): journaled, never retried by itself, released by the operator", () => {
  const noMotion = () => Object.assign(new Error("the toolpath was refused"), { code: "UNSAFE_TOOLPATH", motion: "none" });

  test("journaled failed-before-motion with its code; the status says failed; the paid retry does not run the machine again", async () => {
    const machine = new FakeMachine();
    machine.fail = noMotion();
    const r = await rig({ machine });
    const { paymentRef } = await r.pay();
    await r.m.settled();
    expect(r.journal.get(r.s.jobId)).toMatchObject({ state: "failed-before-motion", error: "UNSAFE_TOOLPATH" });
    expect(logged()).toMatch(new RegExp(`journal release ${r.s.jobId} --bed-checked`));
    expect(await r.status(r.s.jobId)).toMatchObject({ code: 200, body: { state: "failed", milled: false, error: "UNSAFE_TOOLPATH" } });
    await r.post(r.s.jobId, { [HEADERS.signature]: encodeHeader({ paymentRef }) });
    await r.m.settled();
    expect(machine.prints).toHaveLength(1);
    // after a restart the status still comes from the journal
    expect(await r.status(r.s.jobId, r.make())).toMatchObject({ body: { state: "failed", error: "UNSAFE_TOOLPATH" } });
  });

  test("resume refuses it, with the release command; after the operator's release the next resume prints the paid job", async () => {
    const machine = new FakeMachine();
    machine.fail = noMotion();
    const r = await rig({ machine });
    await r.pay();
    await r.m.settled();
    expect(await r.make().resume()).toBe(0);
    expect(logged()).toMatch(/failed before any motion \(UNSAFE_TOOLPATH\).*journal release/);
    expect(machine.prints).toHaveLength(1);
    machine.fail = null; // the operator fixed the cause (e.g. the config), looked at the bed, and releases it
    expect(r.journal.release(r.s.jobId, { bedChecked: true }).state).toBe("failed-before-motion");
    const restarted = r.make();
    expect(await restarted.resume()).toBe(1);
    await restarted.settled();
    expect(machine.prints).toHaveLength(2);
    expect(r.journal.get(r.s.jobId)?.state).toBe("done");
    expect((await r.s.board.getJob(r.s.jobId)).state).toBe("Done");
  });

  test("a failure where the machine may have moved stays 'started' (an operator must look at the bed)", async () => {
    const machine = new FakeMachine();
    machine.fail = Object.assign(new Error("Unknown command"), { code: "UNKNOWN_COMMAND", motion: "possible" });
    const r = await rig({ machine });
    await r.pay();
    await r.m.settled();
    expect(r.journal.get(r.s.jobId)?.state).toBe("started");
  });
});
