// The verifier service: designers pay a small fee (payment ③) to have their revealed layout checked by the pinned
// pipeline image; the signed-off report is stored by its hash and its verdict is posted to the job board.
//
//   POST /verify {jobId, designer}
//     no payment → 402 with the registry's price (eth.fabswarm.verifier.price) and payee (eth.fabswarm.hedera-account)
//     paid       → fetch the layout, draft and rules by hash, run `pcbpipe verify` offline in the container,
//                  store the report, postScore, answer { reportHash, report }
//
// Everything that can fail for a reason the designer could not have avoided is checked BEFORE a fee is asked for
// (job exists, designer revealed, not scored yet, score window open, no check already running).
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalBytes, hashBytes, Report, RemoteError,
  type Address, type FilesPort, type Hex, type JobBoardPort, type JobView, type PaymentRequirements, type PaymentVerifierPort, type RegistryPort,
} from "@fabswarm/core";
import { MAX_TIMEOUT_SECONDS as MAX_X402_TIMEOUT, requireX402Payment, type RequireX402PaymentOptions } from "@fabswarm/adapter-x402";
import { requirePayment, type PaidEnv, type PaymentClaims, type PaymentGate } from "@fabswarm/core/server";
import type { RunOptions, RunResult } from "@fabswarm/pipeline-client";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { Semaphore } from "./semaphore.ts";
import { MemoryRunCounts, type RunCounts } from "./state.ts";

// x402 mode: the fee is a signed Hedera transfer that the facilitator settles AFTER the check ran (the adapter's seller).
// network/assetId are what the 402 advertises ("hedera:testnet", "0.0.0"); claims must be the durable store, ONE per payTo.
export type VerifierX402 = Pick<RequireX402PaymentOptions, "facilitator" | "network" | "assetId" | "claims" | "handlerBudgetSeconds" | "txStatus" | "confirmSettlement">;

export interface VerifierDeps {
  board: JobBoardPort;
  registry: RegistryPort;
  files: FilesPort;
  paymentVerifier?: PaymentVerifierPort; // the phase-1 / chain ledger path; exactly one of this (with claims) and x402
  claims?: PaymentClaims;
  x402?: VerifierX402;
  gate?: PaymentGate; // an adapter's own payment gate (x402 on Tachi, settled AFTER the check); pass network and asset with it
  runCounts?: RunCounts; // pipeline runs begun per (job, designer), default in memory; main.ts passes the file-backed one so a restart does not reset the cap
  address: Address; // this verifier's own address: the only one the job board accepts scores from
  name: string; // registry name, e.g. "verifier.fabswarm.eth"
  image: string; // pipeline image reference, recorded in every report
  runPipeline: (args: string[], opts: RunOptions) => Promise<RunResult>;
  now: () => number; // unix seconds
  maxConcurrent?: number; // simultaneous pipeline runs, default 2
  scoreMarginSeconds?: number; // refuse to quote when fewer than this many seconds remain before scoreDl (default 20), so a fee is never taken for a check that cannot finish in time
  maxQueue?: number; // checks allowed to wait for a free slot before new ones are refused (409 BUSY), default 16
  timeoutMs?: number; // per pipeline run, default 180000
  workDir?: string; // where per-check scratch directories go, default the OS temp dir
  network?: string; // x402 network id for the fee quote, default "local"
  asset?: string; // default "HBAR"
}

const Body = z.strictObject({
  jobId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  designer: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
});

const MAX_RUNS = 3;

// A signed Hedera payment lives about 112-117 s from signing. The adapter refuses one with less than handlerBudgetSeconds
// left, so the check plus the settlement must fit in it: the pipeline timeout has to be well under the budget (README
// of adapter-x402, option D) and few checks may wait for a slot.
export const X402_HANDLER_BUDGET_SECONDS = 70;
export const X402_PIPELINE_TIMEOUT_MS = 45_000;
export const X402_MAX_QUEUE = 2;
// An adapter gate (x402 on Tachi): the buyer signs a payment valid for GATE_TIMEOUT_SECONDS, the gate wants
// GATE_HANDLER_BUDGET_SECONDS of it left on arrival, and the check plus the settlement (one Tachi block, ~5-15 s) must fit
// in that budget.
export const GATE_TIMEOUT_SECONDS = 300;
export const GATE_HANDLER_BUDGET_SECONDS = 150;
export const GATE_PIPELINE_TIMEOUT_MS = 120_000;

class HttpError extends Error {
  readonly status: 400 | 404 | 409 | 502;
  readonly code: string;
  constructor(status: HttpError["status"], code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function createVerifierApp(d: VerifierDeps): Hono<PaidEnv> {
  if ([d.x402, d.gate, d.paymentVerifier && d.claims].filter(Boolean).length !== 1 || ((d.x402 || d.gate) && (d.paymentVerifier || d.claims))) {
    throw new Error("createVerifierApp: give exactly one of x402, gate, or paymentVerifier together with claims");
  }
  const budgetSeconds = d.x402?.handlerBudgetSeconds ?? X402_HANDLER_BUDGET_SECONDS;
  const timeoutMs = d.timeoutMs ?? (d.x402 ? X402_PIPELINE_TIMEOUT_MS : d.gate ? GATE_PIPELINE_TIMEOUT_MS : 180_000);
  if (d.x402 && timeoutMs + 10_000 > budgetSeconds * 1000) {
    throw new Error(`createVerifierApp: the pipeline timeout (${timeoutMs} ms) does not fit the x402 handler budget (${budgetSeconds} s); a payment would expire while the check runs`);
  }
  const maxQueue = d.maxQueue ?? (d.x402 ? X402_MAX_QUEUE : 16);
  const app = new Hono<PaidEnv>();
  const pool = new Semaphore(d.maxConcurrent ?? 2);
  const running = new Set<string>();
  const runsStarted = d.runCounts ?? new MemoryRunCounts(); // pipeline runs begun per (job, designer): one fee buys at most MAX_RUNS
  const scoreDls = new WeakMap<Request, number>(); // the quote step has the job; the paid step records its score deadline with the count
  const key = (jobId: number, designer: string) => `${jobId}:${designer}`;

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ code: err.code }, err.status);
    if (err instanceof RemoteError) return c.json({ code: "UPSTREAM_ERROR" }, 502);
    console.error(err);
    return c.json({ code: "INTERNAL" }, 500);
  });
  app.notFound((c) => c.json({ code: "NOT_FOUND" }, 404));
  app.get("/health", (c) => c.json({ ok: true }));

  async function loadJob(jobId: number): Promise<JobView> {
    try {
      return await d.board.getJob(jobId);
    } catch (e) {
      if (e instanceof RemoteError && e.code === "NO_JOB") throw new HttpError(404, "NO_JOB");
      throw e;
    }
  }

  async function parse(c: { req: { json(): Promise<unknown> } }): Promise<{ jobId: number; designer: Address }> {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new HttpError(400, "BAD_JSON");
    }
    const r = Body.safeParse(raw);
    if (!r.success) throw new HttpError(400, "BAD_REQUEST");
    return { jobId: r.data.jobId, designer: r.data.designer.toLowerCase() as Address };
  }

  const getRequirements = async (c: Context): Promise<PaymentRequirements | { status: 400 | 404 | 409; code: string }> => {
    try {
      const { jobId, designer } = await parse(c);
      const job = await loadJob(jobId);
      if (!job.reveals.some((r) => r.designer.toLowerCase() === designer)) throw new HttpError(409, "NOT_REVEALED");
      if (job.scores.some((s) => s.designer.toLowerCase() === designer)) throw new HttpError(409, "ALREADY_SCORED");
      if (d.now() + (d.scoreMarginSeconds ?? 20) >= job.scoreDl) throw new HttpError(409, "SCORE_CLOSED");
      if (running.has(key(jobId, designer))) throw new HttpError(409, "VERIFY_IN_PROGRESS");
      if (runsStarted.get(jobId, designer) >= MAX_RUNS) throw new HttpError(409, "TOO_MANY_RUNS");
      if (pool.queued >= maxQueue) throw new HttpError(409, "BUSY");
      scoreDls.set(c.req.raw, job.scoreDl);
      const price = await d.registry.getText(d.name, "eth.fabswarm.verifier.price");
      const payTo = await d.registry.getText(d.name, "eth.fabswarm.hedera-account");
      if (!price || !payTo || !/^(0|[1-9][0-9]*)$/.test(price)) throw new HttpError(409, "NOT_CONFIGURED");
      return {
        scheme: "exact", network: d.x402?.network ?? d.network ?? "local", asset: d.x402?.assetId ?? d.asset ?? "HBAR", amount: price, payTo, maxTimeoutSeconds: d.x402 ? MAX_X402_TIMEOUT : d.gate ? GATE_TIMEOUT_SECONDS : 120,
        extra: { jobId, designer },
      };
    } catch (e) {
      if (e instanceof HttpError && e.status !== 502) return { status: e.status, code: e.code };
      throw e;
    }
  };

  const gate = d.x402
    ? requireX402Payment({ ...d.x402, getRequirements, handlerBudgetSeconds: budgetSeconds, maxTimeoutSeconds: MAX_X402_TIMEOUT })
    : d.gate
      ? d.gate.middleware(getRequirements)
      : requirePayment({ claims: d.claims!, verifier: d.paymentVerifier!, getRequirements });

  app.post(
    "/verify",
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ code: "TOO_LARGE" }, 413) }),
    gate,
    async (c) => {
      const { jobId, designer } = await parse(c);
      const k = key(jobId, designer);
      if (running.has(k)) return c.json({ code: "VERIFY_IN_PROGRESS" }, 409);
      running.add(k);
      try {
        await runsStarted.bump(jobId, designer, scoreDls.get(c.req.raw) ?? d.now()); // durable before the run starts; if it cannot be written the error is a 500 and the fee stays usable
        return await check(c, jobId, designer);
      } catch (e) {
        if (e instanceof HttpError) return c.json({ code: e.code }, e.status);
        if (e instanceof RemoteError) return c.json({ code: e.code === "NOT_FOUND" ? "FILE_MISSING" : e.status === 409 ? e.code : "UPSTREAM_ERROR" }, e.status === 409 ? 409 : 502);
        throw e;
      } finally {
        running.delete(k);
      }
    },
  );

  async function check(c: { json: (body: unknown, status?: 200) => Response }, jobId: number, designer: Address): Promise<Response> {
    const job = await loadJob(jobId);
    const reveal = job.reveals.find((r) => r.designer.toLowerCase() === designer);
    if (!reveal) throw new HttpError(409, "NOT_REVEALED");

    const fetchChecked = async (hash: Hex): Promise<Uint8Array> => {
      const bytes = await d.files.get(hash);
      if (hashBytes(bytes) !== hash.toLowerCase()) throw new HttpError(502, "FILE_MISMATCH");
      return bytes;
    };
    const [layout, draft, rules] = await Promise.all([fetchChecked(reveal.layoutHash), fetchChecked(job.draftHash), fetchChecked(job.rulesHash)]);

    const base = d.workDir ?? tmpdir();
    await mkdir(base, { recursive: true });
    const dir = await mkdtemp(join(base, "fabswarm-verify-"));
    let result: RunResult;
    try {
      await Promise.all([
        writeFile(join(dir, "layout.kicad_pcb"), layout),
        writeFile(join(dir, "draft.json"), draft),
        writeFile(join(dir, "rules.json"), rules),
      ]);
      const args = [
        "verify", "--layout", "/work/layout.kicad_pcb", "--draft", "/work/draft.json", "--rules", "/work/rules.json",
        "--image", d.image, "--job", String(jobId), "--designer", designer,
        "--layout-hash", reveal.layoutHash, "--draft-hash", job.draftHash, "--rules-hash", job.rulesHash,
      ];
      result = await pool.run(() =>
        d.runPipeline(args, { mounts: [{ host: dir, container: "/work", readOnly: true }], network: "none", image: d.image, timeoutMs }),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    if (result.timedOut) throw new HttpError(502, "PIPELINE_TIMEOUT");
    if (result.code !== 0) {
      console.error(`pipeline verify exited ${result.code}: ${result.stderr.slice(-400)}`);
      throw new HttpError(502, "PIPELINE_FAILED");
    }

    const report = parseReport(result.stdout);
    const expected = { jobId, designer, layoutHash: reveal.layoutHash, draftHash: job.draftHash, rulesHash: job.rulesHash };
    if (!report || (Object.keys(expected) as (keyof typeof expected)[]).some((k) => String(report[k]).toLowerCase() !== String(expected[k]).toLowerCase())) {
      throw new HttpError(502, "PIPELINE_BAD_REPORT");
    }

    const reportHash = await d.files.put(result.stdout);
    if (reportHash !== hashBytes(result.stdout)) throw new HttpError(502, "FILE_MISMATCH");
    await d.board.postScore({ jobId, designer, pass: report.pass, areaMm2: report.features.areaMm2, reportHash, verifier: d.address });
    return c.json({ reportHash, report });
  }

  return app;
}

// The pipeline prints canonical JSON; accept it only if it is a valid Report AND exactly the canonical bytes of it,
// so the stored bytes (and their hash) are the ones anyone re-running `verify` will get.
function parseReport(bytes: Uint8Array): Report | null {
  try {
    const parsed = Report.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    if (!parsed.success) return null;
    const a = canonicalBytes(parsed.data);
    return a.length === bytes.length && a.every((v, i) => v === bytes[i]) ? parsed.data : null;
  } catch {
    return null;
  }
}
