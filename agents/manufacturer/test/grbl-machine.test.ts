// The real machine behind the real manufacturer app, with a fake pcb2gcode, a fake GRBL and a fake camera: a paid print ends with
// PrintDone carrying the hash of the photo; an unsafe toolpath never reaches the serial port.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { decodeHeader, encodeHeader, hashBytes, HEADERS, LedgerVerifier, type PaymentRequired } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { GrblMachine, parseMachineConfig, type ArmPort, type CommandRunner } from "@fabswarm/machine";
import { FakeGrbl } from "@fabswarm/machine/testing";
import { createManufacturer, type Machine } from "../src/app.ts";
import { CLIENT, setup } from "./harness.ts";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const GOOD = ["G21", "G90", "S10000", "G0 Z2", "M3", "G0 X10 Y10", "G1 Z-0.05 F100", "G1 X40 Y10", "G0 Z2", "M5", "M2"].join("\n");
const armed: ArmPort = { check: async () => ({ armed: true, reason: "armed", ageMs: 1 }), waitUntilArmed: async () => {} };

async function rig(gcode: string) {
  const s = await setup();
  const cfg = parseMachineConfig({ serial: { device: "/dev/ttyFAKE0" }, photo: { retryDelayMs: 0 } });
  const fakes: FakeGrbl[] = [];
  const runner: CommandRunner = async (_c, _a, o) => {
    await mkdir(join(o.cwd, "out"), { recursive: true });
    await writeFile(join(o.cwd, "out", "back.ngc"), gcode);
    return { code: 0, stdout: "", stderr: "", timedOut: false };
  };
  const machine = new GrblMachine(cfg, {
    files: s.files, runner, arm: armed, sleep: async () => {},
    grbl: { statusIntervalMs: 0, finishPollMs: 1, gatePollMs: 1, holdSettleMs: 20, resetTimeoutMs: 100, silenceTimeoutMs: 500 },
    openTransport: async () => (fakes.push(new FakeGrbl()), fakes.at(-1)!),
    capture: async () => JPEG,
  });
  // GrblMachine is assignable to the manufacturer's Machine interface: this line is checked by `tsc`
  const asMachine: Machine = machine;
  const m = createManufacturer({ ...s.cfg, simulate: false }, { ...s.m.deps, claims: new MemoryClaims(), machine: asMachine, paymentVerifier: new LedgerVerifier("http://api.test", s.api.fetch) });
  const post = (headers: Record<string, string> = {}) => m.app.request("/print", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jobId: s.jobId }) });
  const pay = async () => {
    const res = await post();
    expect(res.status).toBe(402);
    const required = decodeHeader<PaymentRequired>(res.headers.get(HEADERS.required)!);
    const paymentRef = await s.payFor(required);
    return post({ [HEADERS.signature]: encodeHeader({ paymentRef }) });
  };
  return { s, m, fakes, pay, machine };
}

describe("manufacturer with a GrblMachine", () => {
  test("a paid print is milled and the job is marked done with the photo's hash", async () => {
    const r = await rig(GOOD);
    const res = await r.pay();
    expect(res.status).toBe(200);
    await r.m.settled();
    const job = await r.s.board.getJob(r.s.jobId);
    expect(job.prints.map((p) => p.type)).toEqual(["PrintStarted", "PrintDone"]);
    const done = job.prints.find((p) => p.type === "PrintDone")!;
    expect(done.ref).toBe(hashBytes(JPEG));
    expect(await r.s.files.get(done.ref as `0x${string}`)).toEqual(JPEG);
    expect(r.fakes).toHaveLength(1);
    expect(r.fakes[0]!.lines).toContain("G1 Z-0.05");
    expect(r.fakes[0]!.spindleOn).toBe(false);
  });

  test("an unsafe toolpath: the money was taken and the print started, but the machine never moves and the job is NOT marked done", async () => {
    const r = await rig(GOOD.replace("G1 X40 Y10", "G1 X400 Y10"));
    const res = await r.pay();
    expect(res.status).toBe(200); // accepted and marked printing; the failure happens in the background print
    await r.m.settled();
    const job = await r.s.board.getJob(r.s.jobId);
    expect(job.prints.map((p) => p.type)).toEqual(["PrintStarted"]);
    expect(r.fakes).toHaveLength(0); // the serial port was never opened
  });
});
