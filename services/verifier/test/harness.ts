// Shared by the verifier tests: the real API in-process, a client with funds, and a fake pipeline runner that
// builds the report from the arguments it is called with (so hashes in the report always match the request).
import { makeApi } from "@fabswarm/api/testing";
import {
  canonicalBytes, commitment, decodeHeader, encodeHeader, hashBytes, hashJson, HEADERS, HttpFiles, HttpJobBoard, HttpRegistry,
  LedgerPayments, LedgerVerifier, type Address, type Hex, type PaymentRequired, type Report,
} from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import type { RunOptions, RunResult } from "@fabswarm/pipeline-client";
import { createVerifierApp, type VerifierDeps } from "../src/app.ts";

export const VERIFIER_NAME = "verifier.fabswarm.eth";
export const VERIFIER_ADDR: Address = "0x00000000000000000000000000000000000000fe";
export const FEE_RECIPIENT: Address = "0x00000000000000000000000000000000000000fa";
export const CLIENT: Address = "0x00000000000000000000000000000000000000c1";
export const D1: Address = "0x00000000000000000000000000000000000000d1";
export const D2: Address = "0x00000000000000000000000000000000000000d2";
export const D3: Address = "0x00000000000000000000000000000000000000d3";
export const FEE = 10_000_000;

export interface PipelineCall { args: string[]; opts: RunOptions; files: Record<string, Uint8Array>; }

export async function setup(over: { runPipeline?: VerifierDeps["runPipeline"]; maxConcurrent?: number; maxQueue?: number; scoreMarginSeconds?: number; files?: VerifierDeps["files"]; claims?: VerifierDeps["claims"]; runCounts?: VerifierDeps["runCounts"] } = {}) {
  const api = makeApi({ t0: 1000, verifier: VERIFIER_ADDR });
  api.registry.setText(VERIFIER_NAME, "eth.fabswarm.verifier.price", String(FEE));
  api.registry.setText(VERIFIER_NAME, "eth.fabswarm.hedera-account", FEE_RECIPIENT);
  const files = new HttpFiles("http://api.test", api.fetch);
  const board = new HttpJobBoard("http://api.test", api.fetch);
  const registry = new HttpRegistry("http://api.test", api.fetch);
  const payments = new LedgerPayments("http://api.test", api.fetch);
  const calls: PipelineCall[] = [];
  const state = { pass: true, areaMm2: 812, exit: 0, stdout: undefined as Uint8Array | undefined, concurrent: 0, maxSeen: 0, delayMs: 0 };

  const fakePipeline: VerifierDeps["runPipeline"] = async (args, opts) => {
    const get = (flag: string) => args[args.indexOf(flag) + 1]!;
    // The runner mounts a host directory at /work; read what the service put there.
    const mount = opts.mounts.find((m) => m.container === "/work")!;
    const { readdirSync, readFileSync } = await import("node:fs");
    const present: Record<string, Uint8Array> = {};
    for (const f of readdirSync(mount.host)) present[f] = new Uint8Array(readFileSync(`${mount.host}/${f}`));
    calls.push({ args, opts, files: present });
    state.concurrent++;
    state.maxSeen = Math.max(state.maxSeen, state.concurrent);
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
    state.concurrent--;
    const report: Report = {
      v: 1, jobId: Number(get("--job")), designer: get("--designer") as Address, layoutHash: get("--layout-hash") as Hex,
      draftHash: get("--draft-hash") as Hex, rulesHash: get("--rules-hash") as Hex, image: get("--image"),
      checks: { parts: state.pass, geometry: state.pass, nets: state.pass, drcErrors: 0, unconnected: 0, outline: state.pass, layers: state.pass },
      features: { areaMm2: state.areaMm2, width: 826, height: 2438, holes: 4, layers: 1 }, pass: state.pass,
    };
    return { code: state.exit, stdout: state.stdout ?? canonicalBytes(report), stderr: state.exit ? "boom" : "", timedOut: false } satisfies RunResult;
  };

  const deps: VerifierDeps = {
    board, registry, files: over.files ?? files, paymentVerifier: new LedgerVerifier("http://api.test", api.fetch), claims: over.claims ?? new MemoryClaims(),
    address: VERIFIER_ADDR, name: VERIFIER_NAME, image: "fabswarm-pipeline:test", runPipeline: over.runPipeline ?? fakePipeline,
    now: () => api.clock.t, maxConcurrent: over.maxConcurrent ?? 2, ...(over.maxQueue !== undefined ? { maxQueue: over.maxQueue } : {}), ...(over.scoreMarginSeconds !== undefined ? { scoreMarginSeconds: over.scoreMarginSeconds } : {}), timeoutMs: 5000,
    ...(over.runCounts ? { runCounts: over.runCounts } : {}),
  };
  const app = createVerifierApp(deps);
  /** A second process over the same API, files, board and pipeline: only what is passed in (claims, runCounts) survives. */
  const restart = (state: { claims?: VerifierDeps["claims"]; runCounts?: VerifierDeps["runCounts"] } = {}) => {
    const { runCounts: _dropped, ...rest } = deps;
    return createVerifierApp({ ...rest, claims: state.claims ?? new MemoryClaims(), ...(state.runCounts ? { runCounts: state.runCounts } : {}) });
  };

  api.ledger.faucet(D1, 1_000_000_000);
  api.ledger.faucet(D2, 1_000_000_000);
  api.ledger.faucet(D3, 1_000_000_000);
  api.ledger.faucet(CLIENT, 1_000_000_000);

  const draftBytes = canonicalBytes({ v: 1, title: "t", note: "stand-in draft" });
  const rulesBytes = canonicalBytes({ v: 1, layers: 1, note: "stand-in rules" });
  const draftHash = await files.put(draftBytes);
  const rulesHash = await files.put(rulesBytes);
  const { jobId } = await board.postJob({ client: CLIENT, draftHash, rulesHash, bounty: 300_000_000, commitDl: 1100, revealDl: 1200, scoreDl: 1300 });

  /** Designer commits a layout (any bytes), time passes into the reveal window, then reveals it. */
  async function reveal(designer: Address, layout: Uint8Array = new TextEncoder().encode(`(kicad_pcb layout of ${designer})`)) {
    const layoutHash = await files.put(layout);
    const salt = hashJson({ salt: designer });
    api.clock.t = 1000;
    await board.commit({ jobId, designer, commitment: commitment(jobId, designer, layoutHash, salt) });
    api.clock.t = 1150;
    await board.reveal({ jobId, designer, layoutHash, salt });
    return { layoutHash, layout };
  }

  /** POST /verify, pay what the 402 asks (as `payer`), retry. Returns both responses and the payment reference. */
  async function verifyPaid(designer: Address, payer: Address = designer) {
    const body = JSON.stringify({ jobId, designer });
    const post = (headers: Record<string, string> = {}) => app.request("/verify", { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
    const first = await post();
    if (first.status !== 402) return { first, second: first, paymentRef: undefined as string | undefined, post };
    const required = decodeHeader<PaymentRequired>(first.headers.get(HEADERS.required)!);
    const { paymentRef } = await payments.pay(required.accepts[0]!, payer);
    const second = await post({ [HEADERS.signature]: encodeHeader({ paymentRef }) });
    return { first, second, paymentRef, post };
  }

  return { api, app, restart, calls, state, files, board, registry, payments, jobId, reveal, verifyPaid, draftHash, rulesHash, draftBytes, rulesBytes, hashBytes };
}
