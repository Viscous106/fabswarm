// Shared by the manufacturer tests: the real API in-process, a finalized job with a winner and a stored report,
// both manufacturers' registry records from the real seed, and a fake pipeline that "exports" fab files.
import { createHash } from "node:crypto";
import { makeApi, VERIFIER } from "@fabswarm/api/testing";
import seed from "@fabswarm/api/seed" with { type: "json" };
import {
  canonicalBytes, commitment, decodeHeader, encodeHeader, hashJson, HEADERS, HttpFiles, HttpJobBoard, HttpRegistry, LedgerPayments, LedgerVerifier,
  type Address, type Hex, type Order, type PaymentRequired, type Report,
} from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import type { RunOptions, RunResult } from "@fabswarm/pipeline-client";
import { createManufacturer, type ManufacturerConfig } from "../src/app.ts";

export const CLIENT: Address = "0x00000000000000000000000000000000000000c1";
export const D1: Address = "0x00000000000000000000000000000000000000d1";
export const MILL: Address = "0x00000000000000000000000000000000000000a1";
export const SIM: Address = "0x00000000000000000000000000000000000000a2";
// The seeded v2 cards on the demo board (812 mm², 14 holes) for the default order (5 bare boards):
// mill = 0.6 setup + 812 mm² × 5 × 76 HBAR/m² + 14 × 5 × 0.001 drilling; sim = the JLC-style $4 offer, quoted x1.4.
export const MILL_PRICE = 97_856_000;
export const SIM_QUOTED = 56_000_000;
export const SIM_HONEST = 40_000_000;

export interface ExportCall { args: string[]; opts: RunOptions; layout: Uint8Array | undefined }

export async function setup(over: { name?: "mill.fabswarm.eth" | "sim.fabswarm.eth"; cheat?: number; finalize?: boolean; exportExit?: number; corruptFab?: boolean; order?: Order } = {}) {
  const name = over.name ?? "mill.fabswarm.eth";
  const api = makeApi({ t0: 1000, verifier: VERIFIER });
  api.registry.seed(seed.records);
  api.registry.setText("mill.fabswarm.eth", "eth.fabswarm.hedera-account", MILL);
  api.registry.setText("sim.fabswarm.eth", "eth.fabswarm.hedera-account", SIM);
  api.registry.setText("mill.fabswarm.eth", "addr", MILL);
  api.registry.setText("sim.fabswarm.eth", "addr", SIM);
  const files = new HttpFiles("http://api.test", api.fetch);
  const board = new HttpJobBoard("http://api.test", api.fetch);
  const registry = new HttpRegistry("http://api.test", api.fetch);
  const payments = new LedgerPayments("http://api.test", api.fetch);
  api.ledger.faucet(CLIENT, 1_000_000_000);

  const rulesText = (await registry.getText("mill.fabswarm.eth", "eth.fabswarm.pcb.rules"))!;
  const rulesBytes = new TextEncoder().encode(rulesText);
  // A valid draft (HLD §9.1): the manufacturer reads its order. No order field: the default, 5 bare boards.
  const draftBytes = canonicalBytes({
    v: 1, title: "Sensor breakout", library: `0x${"ab".repeat(32)}`,
    parts: [{ ref: "J1", fp: "PinHeader_1x04_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "D1", fp: "LED_1206" }],
    nets: [{ name: "VCC", pins: ["J1.1", "R1.1"] }, { name: "LED_A", pins: ["R1.2", "D1.1"] }, { name: "GND", pins: ["J1.4", "D1.2"] }],
    limits: { maxWidth: 6000, maxHeight: 4000 },
    ...(over.order ? { order: over.order } : {}),
  });
  const layoutBytes = new TextEncoder().encode("(kicad_pcb the winning layout)");
  const rulesHash = await files.put(rulesBytes);
  const draftHash = await files.put(draftBytes);
  const layoutHash = await files.put(layoutBytes);
  const report: Report = {
    v: 1, jobId: 1, designer: D1, layoutHash, draftHash, rulesHash, image: "fabswarm-pipeline:test",
    checks: { parts: true, geometry: true, nets: true, drcErrors: 0, unconnected: 0, outline: true, layers: true },
    features: { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 }, pass: true,
  };

  // Posts a job and takes it through commit, reveal and score for D1 (the winner); `finalize` closes it.
  const makeJob = async (base: number, finalize: boolean) => {
    const { jobId } = await board.postJob({ client: CLIENT, draftHash, rulesHash, bounty: 300_000_000, commitDl: base + 100, revealDl: base + 200, scoreDl: base + 300 });
    const salt = hashJson({ s: jobId });
    await board.commit({ jobId, designer: D1, commitment: commitment(jobId, D1, layoutHash, salt) });
    api.clock.t = base + 150;
    await board.reveal({ jobId, designer: D1, layoutHash, salt });
    const rep = { ...report, jobId };
    const repHash = await files.put(canonicalBytes(rep));
    await board.postScore({ jobId, designer: D1, pass: true, areaMm2: 812, reportHash: repHash, verifier: VERIFIER });
    api.clock.t = base + 300;
    if (finalize) await board.finalize({ jobId, caller: CLIENT });
    return { jobId, reportHash: repHash };
  };
  const first = await makeJob(1000, over.finalize !== false);
  const { jobId } = first;
  const reportHash = first.reportHash;
  const addFinalizedJob = () => makeJob(api.clock.t, true);

  const exportCalls: ExportCall[] = [];
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const fab = { files: [{ name: "board-B_Cu.gbr", sha256: sha("G04 copper*") }, { name: "board.drl", sha256: sha("M48") }] };
  const runPipeline = async (args: string[], opts: RunOptions): Promise<RunResult> => {
    const { readdirSync, readFileSync, writeFileSync } = await import("node:fs");
    const inMount = opts.mounts.find((m) => m.container === "/in");
    const outMount = opts.mounts.find((m) => m.container === "/out")!;
    exportCalls.push({ args, opts, layout: inMount ? new Uint8Array(readFileSync(`${inMount.host}/${readdirSync(inMount.host)[0]}`)) : undefined });
    if (over.exportExit) return { code: over.exportExit, stdout: new Uint8Array(), stderr: "export failed", timedOut: false };
    writeFileSync(`${outMount.host}/board-B_Cu.gbr`, over.corruptFab ? "G04 tampered*" : "G04 copper*");
    writeFileSync(`${outMount.host}/board.drl`, "M48");
    writeFileSync(`${outMount.host}/manifest.json`, JSON.stringify(fab));
    return { code: 0, stdout: new TextEncoder().encode(JSON.stringify(fab)), stderr: "", timedOut: false };
  };

  const cfg: ManufacturerConfig = { name, address: name === "mill.fabswarm.eth" ? MILL : SIM, cheat: over.cheat ?? (name === "sim.fabswarm.eth" ? 1.4 : 1), simulate: true, printSeconds: 5 };
  // The simulated print time is held until a test releases it, so "Printing" can be observed before "Done".
  const sleeps: number[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  // Lets a test hold one payment's verification while another request runs (a race between two payments).
  const hooks = { beforeVerify: async (_ref: string): Promise<void> => {} };
  const ledgerVerifier = new LedgerVerifier("http://api.test", api.fetch);
  const m = createManufacturer(cfg, {
    board, registry, files,
    paymentVerifier: { verify: async (ref, req) => (await hooks.beforeVerify(ref), ledgerVerifier.verify(ref, req)) }, claims: new MemoryClaims(), runPipeline, image: "fabswarm-pipeline:test",
    sleep: async (ms) => {
      sleeps.push(ms);
      await gate;
    }, timeoutMs: 5000,
  });

  const post = (headers: Record<string, string> = {}, body: unknown = { jobId }) =>
    m.app.request("/print", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const quote = async () => {
    const res = await post();
    return { res, required: res.status === 402 ? decodeHeader<PaymentRequired>(res.headers.get(HEADERS.required)!) : undefined };
  };
  const payFor = async (required: PaymentRequired, payer: Address = CLIENT) => (await payments.pay(required.accepts[0]!, payer)).paymentRef;
  const paid = async () => {
    const { required } = await quote();
    const paymentRef = await payFor(required!);
    return { res: await post({ [HEADERS.signature]: encodeHeader({ paymentRef }) }), paymentRef, required: required! };
  };

  const finish = async () => {
    release();
    await m.settled();
  };

  return { api, m, cfg, finish, hooks, addFinalizedJob, makeJob, board, files, registry, payments, jobId, exportCalls, fab, sleeps, post, quote, payFor, paid, report, reportHash, layoutHash, draftHash, rulesHash, rulesBytes, layoutBytes };
}
