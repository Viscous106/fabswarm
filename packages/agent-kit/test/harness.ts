// Shared by the agent-kit tests: the real API in-process, both manufacturers and the verifier as real Hono apps with
// fake pipelines, and an injected `fetch` that routes the registry's agent-endpoint[web] URLs to those apps
// (so nothing listens on a port and nothing is hard-coded to localhost in the kit itself).
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeApi, VERIFIER } from "@fabswarm/api/testing";
import seed from "@fabswarm/api/seed" with { type: "json" };
import {
  canonicalBytes, commitment, hashJson, HttpFiles, HttpJobBoard, HttpRegistry, LedgerVerifier,
  type Address, type Draft, type Hex, type Report,
} from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { createManufacturer } from "@fabswarm/manufacturer";
import type { RunOptions, RunResult } from "@fabswarm/pipeline-client";
import { createVerifierApp } from "@fabswarm/verifier";
import { postJob } from "../src/client.ts";
import { createCtx, type KitCtx } from "../src/ctx.ts";
import type { Policy } from "../src/budget.ts";
import type { KitState } from "../src/state.ts";

export const API_URL = "http://api.test";
export const KEY_CLIENT: Hex = `0x${"11".repeat(32)}`;
export const KEY_DESIGNER: Hex = `0x${"22".repeat(32)}`;
export const MILL: Address = "0x00000000000000000000000000000000000000a1";
export const SIM: Address = "0x00000000000000000000000000000000000000a2";
export const FEE_RECIPIENT: Address = "0x00000000000000000000000000000000000000fa";
export const D1: Address = "0x00000000000000000000000000000000000000d1"; // a scripted designer used to make a winner
export const ATTACKER: Address = "0x00000000000000000000000000000000000000bb";
// The seeded v2 cards on the demo board for the default order (5 bare boards): the mill's setup + milling + drilling,
// and the JLC-style fab's $4 special offer, which the SIMULATED sim quotes x1.4 (still the cheapest quote).
export const MILL_PRICE = 97_856_000;
export const SIM_QUOTED = 56_000_000;
export const SIM_HONEST = 40_000_000;
export const FEE = 10_000_000;
export const RATECARD = "eth.fabswarm.pcb.ratecard";
export const RULES = "eth.fabswarm.pcb.rules";
export const DURATIONS = { commitMin: 1, revealMin: 1, scoreMin: 1 }; // from t=1000: commitDl 1060, revealDl 1120, scoreDl 1180
export const LIBRARY: Hex = (seed.records.find((r) => r.key === "eth.fabswarm.library")!.value) as Hex;

export const DRAFT: Draft = {
  v: 1,
  title: "led blinker",
  library: LIBRARY,
  parts: [{ ref: "R1", fp: "R_1206" }, { ref: "D1", fp: "LED_1206" }],
  nets: [{ name: "N1", pins: ["R1.1", "D1.1"] }, { name: "GND", pins: ["R1.2", "D1.2"] }],
  limits: { maxWidth: 8000, maxHeight: 6000 },
};

export interface Routes {
  [origin: string]: { request: (url: string, init?: RequestInit) => Response | Promise<Response> };
}

type Next = (url: string, init?: RequestInit) => Promise<Response>;
const dirs: string[] = [];

export function tmpDir(prefix = "fabswarm-kit-test-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

export function cleanup(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

export const REPORT_FEATURES = { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 };

export async function setup(over: { policy?: Partial<Policy> } = {}) {
  const api = makeApi({ t0: 1000, verifier: VERIFIER });
  api.registry.seed(seed.records);
  api.registry.setText("mill.fabswarm.eth", "eth.fabswarm.hedera-account", MILL);
  api.registry.setText("sim.fabswarm.eth", "eth.fabswarm.hedera-account", SIM);
  api.registry.setText("verifier.fabswarm.eth", "eth.fabswarm.hedera-account", FEE_RECIPIENT);

  const files = new HttpFiles(API_URL, api.fetch);
  const board = new HttpJobBoard(API_URL, api.fetch);
  const registry = new HttpRegistry(API_URL, api.fetch);
  const ledgerVerifier = new LedgerVerifier(API_URL, api.fetch);

  // Manufacturers: the real app, a fake export pipeline, a print that never finishes (the job stays "Printing").
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const fab = { files: [{ name: "board-B_Cu.gbr", sha256: sha("G04 copper*") }, { name: "board.drl", sha256: sha("M48") }] };
  const knobs = { exportFails: false, verifyFails: false };
  const exportPipeline = async (_args: string[], opts: RunOptions): Promise<RunResult> => {
    if (knobs.exportFails) return { code: 1, stdout: new Uint8Array(), stderr: "export failed", timedOut: false };
    const out = opts.mounts.find((m) => m.container === "/out")!;
    writeFileSync(`${out.host}/board-B_Cu.gbr`, "G04 copper*");
    writeFileSync(`${out.host}/board.drl`, "M48");
    return { code: 0, stdout: new TextEncoder().encode(JSON.stringify(fab)), stderr: "", timedOut: false };
  };
  const mfr = (name: "mill.fabswarm.eth" | "sim.fabswarm.eth", address: Address, cheat: number) =>
    createManufacturer(
      { name, address, cheat, simulate: true, printSeconds: 5 },
      {
        board, registry, files, paymentVerifier: ledgerVerifier, claims: new MemoryClaims(), runPipeline: exportPipeline, image: "fabswarm-pipeline:test",
        sleep: () => new Promise<void>(() => {}), timeoutMs: 5000, workDir: tmpDir("fabswarm-print-"),
      },
    );
  const mill = mfr("mill.fabswarm.eth", MILL, 1);
  const sim = mfr("sim.fabswarm.eth", SIM, 1.4);

  // Verifier: the real app; the fake pipeline builds the report from its arguments, so hashes always match.
  const verifierCalls: string[][] = [];
  const verifyPipeline = async (args: string[]): Promise<RunResult> => {
    verifierCalls.push(args);
    if (knobs.verifyFails) return { code: 1, stdout: new Uint8Array(), stderr: "pipeline failed", timedOut: false };
    const get = (flag: string) => args[args.indexOf(flag) + 1]!;
    const report: Report = {
      v: 1, jobId: Number(get("--job")), designer: get("--designer") as Address, layoutHash: get("--layout-hash") as Hex,
      draftHash: get("--draft-hash") as Hex, rulesHash: get("--rules-hash") as Hex, image: get("--image"),
      checks: { parts: true, geometry: true, nets: true, drcErrors: 0, unconnected: 0, outline: true, layers: true },
      features: REPORT_FEATURES, pass: true,
    };
    return { code: 0, stdout: canonicalBytes(report), stderr: "", timedOut: false };
  };
  const verifier = createVerifierApp({
    board, registry, files, paymentVerifier: ledgerVerifier, claims: new MemoryClaims(), address: VERIFIER, name: "verifier.fabswarm.eth",
    image: "fabswarm-pipeline:test", runPipeline: verifyPipeline, now: () => api.clock.t, workDir: tmpDir("fabswarm-verify-"),
  });

  const routes: Routes = {
    [API_URL]: { request: (u, i) => api.fetch(u, i) },
    "http://localhost:8791": mill.app,
    "http://localhost:8792": sim.app,
    "http://localhost:8788": verifier,
  };
  const base: Next = async (url, init) => {
    const route = routes[new URL(url).origin];
    if (!route) throw new TypeError(`fetch failed: nothing listens at ${url}`);
    return route.request(url, init);
  };
  const s = {
    intercept: null as ((url: string, init: RequestInit | undefined, next: Next) => Promise<Response>) | null,
  };
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return s.intercept ? s.intercept(url, init, base) : base(url, init);
  }) as typeof fetch;

  const homes = new Map<string, string>();
  function ctx(key: Hex, o: { policy?: Partial<Policy>; home?: string } = {}): KitCtx {
    const home = o.home ?? tmpDir();
    const c = createCtx({ apiUrl: API_URL, key, home, policy: { ...over.policy, ...o.policy }, fetch: fetchImpl, now: () => api.clock.t });
    homes.set(c.account.address, home);
    return c;
  }
  const client = ctx(KEY_CLIENT);
  const designer = ctx(KEY_DESIGNER);
  api.ledger.faucet(client.account.address, 1_000_000_000);
  api.ledger.faucet(designer.account.address, 200_000_000);

  const transfers = () => Number(api.db.prepare("SELECT COUNT(*) AS n FROM ledger_tx WHERE reason = '402-payment'").get()?.n ?? 0);
  const homeOf = (c: KitCtx) => homes.get(c.account.address)!;
  const stateOf = (c: KitCtx) => JSON.parse(readFileSync(join(homeOf(c), "state.json"), "utf8")) as KitState;
  // The stored salt / layout hash for a job, whatever instance key it is stored under ("<id>@<fingerprint>" or legacy "<id>").
  const saltOf = (c: KitCtx, id: number) => {
    const st = stateOf(c);
    const k = Object.keys(st.salts).find((x) => x === String(id) || x.startsWith(`${id}@`));
    return k ? st.salts[k] : undefined;
  };
  const layoutOf = (c: KitCtx, id: number) => {
    const st = stateOf(c);
    const k = Object.keys(st.layouts).find((x) => x === String(id) || x.startsWith(`${id}@`));
    return k ? st.layouts[k] : undefined;
  };
  const paid = (c: KitCtx, key: string) => pick(stateOf(c).paidJobs, key);
  const writeTmp = (name: string, content: string) => {
    const dir = tmpDir("fabswarm-layouts-");
    mkdirSync(dir, { recursive: true });
    const p = join(dir, name);
    writeFileSync(p, content);
    return p;
  };

  // A finalized job: the client posts it (through the kit), a scripted designer D1 wins it with a stored report.
  async function finalizedJob(c: KitCtx = client, draft: Draft = DRAFT) {
    const t0 = api.clock.t;
    const posted = await postJob(c, draft, 300_000_000, DURATIONS);
    const { jobId, draftHash, rulesHash } = posted;
    const layoutHash = await files.put(new TextEncoder().encode("(kicad_pcb the winning layout)"));
    const salt = hashJson({ s: 1 });
    await board.commit({ jobId, designer: D1, commitment: commitment(jobId, D1, layoutHash, salt) });
    api.clock.t = t0 + 90;
    await board.reveal({ jobId, designer: D1, layoutHash, salt });
    const report: Report = {
      v: 1, jobId, designer: D1, layoutHash, draftHash, rulesHash, image: "fabswarm-pipeline:test",
      checks: { parts: true, geometry: true, nets: true, drcErrors: 0, unconnected: 0, outline: true, layers: true },
      features: REPORT_FEATURES, pass: true,
    };
    const reportHash = await files.put(canonicalBytes(report));
    await board.postScore({ jobId, designer: D1, pass: true, areaMm2: 812, reportHash, verifier: VERIFIER });
    api.clock.t = t0 + 200;
    await board.finalize({ jobId, caller: c.account.address });
    return { jobId, layoutHash, reportHash, draftHash, rulesHash };
  }

  return { knobs, api, s, files, board, registry, ctx, client, designer, transfers, homeOf, stateOf, paid, saltOf, layoutOf, writeTmp, finalizedJob, verifierCalls, fetch: fetchImpl,
    get intercept() { return s.intercept; }, set intercept(v) { s.intercept = v; } };
}

// The entry stored for a payment key like "print:3", whether it is stored fingerprinted ("print:3@<fp>") or legacy.
export function pick<T>(record: Record<string, T>, key: string): T | undefined {
  const k = Object.keys(record).find((x) => x === key || x.startsWith(`${key}@`));
  return k ? record[k] : undefined;
}

export type Harness = Awaited<ReturnType<typeof setup>>;
