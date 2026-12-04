// The manufacturer agent: sells a print of the winning board over the 402 flow (payment ②).
//
//   POST /print {jobId}
//     no payment → 402 quoting rate card × the winner's measured board, bound to job, layout and report hash
//     paid       → markPrinting(payment ref) → export Gerber/drill offline → store the files by hash → answer them
//                  → after the print time (simulated in phase 1) markDone(hash of the fab manifest)
//
// Everything that cannot succeed is refused BEFORE money is asked for: unknown job, job not finalized, a board this
// machine cannot make, a job already paid or already being printed by someone else.
//
// A paid print is idempotent: the same payment reference retried (after a failed export, or after a restart)
// continues the same print and never marks it started twice; a different payment for the same job is refused.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canMake, canonicalBytes, checkOrder, Draft, orderOf, rejects, decodeHeader, hashBytes, HEADERS, RateCard, RemoteError, Report, Rules,
  type Address, type FilesPort, type Hex, type JobBoardPort, type JobView, type PaymentRequirements, type PaymentVerifierPort, type RegistryPort,
} from "@pcbx/core";
import { requirePayment, type PaidEnv, type PaymentClaims } from "@pcbx/core/server";
import type { RunOptions, RunResult } from "@pcbx/pipeline-client";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { buildQuote } from "./quote.ts";

export interface ManufacturerConfig {
  name: string; // registry name, e.g. "mill.pcbx.eth"
  address: Address; // the identity the job board records print events under
  cheat: number; // 1 = honest. The SIMULATED demo manufacturer charges 1.4x its own rate card.
  simulate: boolean; // no real machine: "print" by waiting printSeconds
  printSeconds: number;
}

// A real machine (phase 4). Given the fab files, it prints and returns the hash of a photo of the finished board.
export interface Machine {
  print(fab: { name: string; bytes: Uint8Array }[]): Promise<Hex>;
}

export interface ManufacturerDeps {
  board: JobBoardPort;
  registry: RegistryPort;
  files: FilesPort;
  paymentVerifier: PaymentVerifierPort;
  claims: PaymentClaims;
  runPipeline: (args: string[], opts: RunOptions) => Promise<RunResult>;
  image: string;
  sleep: (ms: number) => Promise<void>;
  machine?: Machine;
  timeoutMs?: number; // per pipeline run, default 120000
  workDir?: string;
  network?: string; // default "local"
  asset?: string; // default "HBAR"
}

const Body = z.strictObject({ jobId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) });
const FabManifest = z.strictObject({
  files: z.array(z.strictObject({ name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/), sha256: z.string().regex(/^[0-9a-f]{64}$/) })).min(1).max(40),
});
type FabManifest = z.infer<typeof FabManifest>;

class HttpError extends Error {
  readonly status: 400 | 404 | 409 | 502;
  readonly code: string;
  readonly detail: string | undefined; // for a human reading the response; clients act on the code only
  constructor(status: HttpError["status"], code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

const ROOT = "pcbx.eth";
const LISTED = "eth.pcbx.manufacturers";
const RATECARD = "eth.pcbx.pcb.ratecard";
const RULES = "eth.pcbx.pcb.rules";
const PAYEE = "eth.pcbx.hedera-account";
const sameAddr = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function createManufacturer(cfg: ManufacturerConfig, d: ManufacturerDeps) {
  if (!cfg.simulate && !d.machine) throw new Error("no machine configured: run with --simulate, or pass a machine");
  if (!Number.isFinite(cfg.cheat) || cfg.cheat <= 0) throw new RangeError(`cheat must be a positive finite number, got ${cfg.cheat}`);
  const app = new Hono<PaidEnv>();
  const completing = new Map<number, Promise<void>>();

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ code: err.code }, err.status);
    if (err instanceof RemoteError) return c.json({ code: "UPSTREAM_ERROR" }, 502);
    console.error(err);
    return c.json({ code: "INTERNAL" }, 500);
  });
  app.notFound((c) => c.json({ code: "NOT_FOUND" }, 404));
  app.get("/health", (c) => c.json({ ok: true, name: cfg.name, simulate: cfg.simulate }));

  async function loadJob(jobId: number): Promise<JobView> {
    try {
      return await d.board.getJob(jobId);
    } catch (e) {
      if (e instanceof RemoteError && e.code === "NO_JOB") throw new HttpError(404, "NO_JOB");
      throw e;
    }
  }

  async function fetchChecked(hash: Hex): Promise<Uint8Array> {
    let bytes: Uint8Array;
    try {
      bytes = await d.files.get(hash);
    } catch (e) {
      if (e instanceof RemoteError && e.code === "NOT_FOUND") throw new HttpError(502, "FILE_MISSING");
      throw e;
    }
    if (hashBytes(bytes) !== hash.toLowerCase()) throw new HttpError(502, "FILE_MISMATCH");
    return bytes;
  }

  async function parseBody(c: { req: { json(): Promise<unknown> } }): Promise<number> {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new HttpError(400, "BAD_JSON");
    }
    const r = Body.safeParse(raw);
    if (!r.success) throw new HttpError(400, "BAD_REQUEST");
    return r.data.jobId;
  }

  const presentedRef = (c: { req: { header(name: string): string | undefined } }): string | null => {
    const sig = c.req.header(HEADERS.signature);
    if (!sig) return null;
    try {
      const v = decodeHeader<{ paymentRef?: unknown }>(sig);
      return typeof v?.paymentRef === "string" ? v.paymentRef : null;
    } catch {
      return null;
    }
  };

  // The addresses whose print events count: this manufacturer and every manufacturer listed in the registry. The job board
  // lets anyone mark a job as printing, so an event from anybody else must not be able to block a sale.
  async function trusted(): Promise<Set<string>> {
    const set = new Set([cfg.address.toLowerCase()]);
    const list = parseJson((await d.registry.getText(ROOT, LISTED)) ?? "[]");
    if (Array.isArray(list)) {
      for (const name of list) {
        if (typeof name !== "string") continue;
        const a = await d.registry.getAddress(name);
        if (a) set.add(a.toLowerCase());
      }
    }
    return set;
  }

  // Who, if anyone, has started printing this job, and has it been finished.
  async function printState(job: JobView) {
    const ok = await trusted();
    const prints = job.prints.filter((p) => ok.has(p.manufacturer.toLowerCase()));
    const started = prints.find((p) => p.type === "PrintStarted");
    return {
      started,
      mine: started !== undefined && sameAddr(started.manufacturer, cfg.address),
      done: prints.some((p) => p.type === "PrintDone" && sameAddr(p.manufacturer, cfg.address)),
    };
  }

  // One paid request per job at a time: the check "nobody has started yet" and markPrinting must not interleave.
  const locks = new Map<number, Promise<unknown>>();
  async function withJobLock<T>(jobId: number, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(jobId) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    locks.set(jobId, tail);
    try {
      return await run;
    } finally {
      if (locks.get(jobId) === tail) locks.delete(jobId);
    }
  }

  function winnerOf(job: JobView): { designer: Address; layoutHash: Hex; reportHash: Hex } {
    if (!["Finalized", "Printing", "Done"].includes(job.state)) throw new HttpError(409, "JOB_NOT_FINALIZED");
    if (!job.winner) throw new HttpError(409, "NO_WINNER");
    const w = job.winner.toLowerCase();
    const reveal = job.reveals.find((r) => r.designer.toLowerCase() === w);
    const score = job.scores.find((s) => s.designer.toLowerCase() === w);
    if (!reveal || !score) throw new HttpError(502, "BAD_JOB");
    return { designer: job.winner, layoutHash: reveal.layoutHash, reportHash: score.reportHash };
  }

  // The requirements this manufacturer would quote right now. Throws an HttpError for anything that makes a quote pointless.
  async function quoteFor(jobId: number, presented: string | null): Promise<PaymentRequirements> {
    const job = await loadJob(jobId);
    const win = winnerOf(job);
    const { started, mine } = await printState(job);
    if (started) {
      if (!mine) throw new HttpError(409, "ALREADY_PRINTING");
      if (presented !== started.ref) throw new HttpError(409, "ALREADY_PAID");
    }

    const [cardHistory, rulesText, payTo] = await Promise.all([d.registry.textHistory(cfg.name, RATECARD), d.registry.getText(cfg.name, RULES), d.registry.getText(cfg.name, PAYEE)]);
    const latest = cardHistory.reduce<{ block: number; value: string } | null>((a, b) => (a === null || b.block > a.block ? b : a), null);
    const card = latest ? RateCard.safeParse(parseJson(latest.value)) : null;
    const mfrRules = rulesText ? Rules.safeParse(parseJson(rulesText)) : null;
    if (!latest || !card?.success || !mfrRules?.success || !payTo) throw new HttpError(409, "NOT_CONFIGURED");

    const jobRules = Rules.safeParse(parseJson(new TextDecoder().decode(await fetchChecked(job.rulesHash))));
    if (!jobRules.success) throw new HttpError(502, "BAD_JOB_RULES");
    if (!canMake(jobRules.data, mfrRules.data)) throw new HttpError(409, "RULES_NOT_SUPPORTED");
    // The order is the draft's, fixed by the job's draftHash: the same order the client agent prices.
    const draft = Draft.safeParse(parseJson(new TextDecoder().decode(await fetchChecked(job.draftHash))));
    if (!draft.success) throw new HttpError(502, "BAD_DRAFT");
    const order = orderOf(draft.data);

    const reportBytes = await fetchChecked(win.reportHash);
    const report = Report.safeParse(parseJson(new TextDecoder().decode(reportBytes)));
    if (!report.success || report.data.jobId !== jobId || !sameAddr(report.data.layoutHash, win.layoutHash)) throw new HttpError(502, "BAD_REPORT");

    // Validated like a fab validates an order: anything beyond this machine's capability or not on its card is refused.
    const cannot = rejects(checkOrder({ card: card.data, features: report.data.features, order, jobRules: jobRules.data, mfrRules: mfrRules.data }));
    if (cannot.length > 0) throw new HttpError(409, "CANNOT_MAKE", cannot.map((i) => i.message).join("; "));

    return buildQuote({
      jobId, layoutHash: win.layoutHash, reportHash: win.reportHash, report: report.data, card: card.data, cardBlock: latest.block, payTo, cheat: cfg.cheat,
      network: d.network ?? "local", asset: d.asset ?? "HBAR", order, jobRules: jobRules.data,
    });
  }

  // Gerber + drill files for the winning layout, made offline in the pipeline image and stored by hash.
  async function exportFab(layoutHash: Hex) {
    const layout = await fetchChecked(layoutHash);
    const base = d.workDir ?? tmpdir();
    await mkdir(base, { recursive: true });
    const dir = await mkdtemp(join(base, "pcbx-print-"));
    try {
      await Promise.all([mkdir(join(dir, "in")), mkdir(join(dir, "out"))]);
      await writeFile(join(dir, "in", "layout.kicad_pcb"), layout);
      const result = await d.runPipeline(["export", "--layout", "/in/layout.kicad_pcb", "-o", "/out"], {
        mounts: [{ host: join(dir, "in"), container: "/in", readOnly: true }, { host: join(dir, "out"), container: "/out" }],
        network: "none", image: d.image, timeoutMs: d.timeoutMs ?? 120_000,
      });
      if (result.timedOut || result.code !== 0) {
        console.error(`pipeline export failed (code ${result.code}, timedOut ${result.timedOut}): ${result.stderr.slice(-400)}`);
        throw new HttpError(502, "EXPORT_FAILED");
      }
      let manifest: FabManifest;
      try {
        manifest = FabManifest.parse(JSON.parse(new TextDecoder().decode(result.stdout)));
      } catch {
        throw new HttpError(502, "EXPORT_FAILED");
      }
      const fab: { name: string; sha256: string; hash: Hex; bytes: Uint8Array }[] = [];
      for (const f of manifest.files) {
        const bytes = new Uint8Array(await readFile(join(dir, "out", f.name)));
        if (createHash("sha256").update(bytes).digest("hex") !== f.sha256) throw new HttpError(502, "EXPORT_FAILED");
        fab.push({ ...f, hash: await putChecked(bytes), bytes });
      }
      const manifestHash = await putChecked(canonicalBytes(manifest));
      return { manifest, manifestHash, fab };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async function putChecked(bytes: Uint8Array): Promise<Hex> {
    const hash = await d.files.put(bytes);
    if (hash !== hashBytes(bytes)) throw new HttpError(502, "FILE_MISMATCH");
    return hash;
  }

  // The print itself runs in the background; its completion is the PrintDone event on the board.
  function finishLater(jobId: number, fab: { name: string; bytes: Uint8Array }[], manifestHash: Hex): void {
    if (completing.has(jobId)) return;
    const p = (async () => {
      try {
        const ref = cfg.simulate ? (await d.sleep(cfg.printSeconds * 1000), manifestHash) : await d.machine!.print(fab);
        await d.board.markDone({ jobId, manufacturer: cfg.address, photoHash: ref });
      } catch (e) {
        console.error(`print of job ${jobId} did not complete:`, e);
      } finally {
        completing.delete(jobId);
      }
    })();
    completing.set(jobId, p);
  }

  app.post(
    "/print",
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ code: "TOO_LARGE" }, 413) }),
    requirePayment({
      claims: d.claims,
      verifier: d.paymentVerifier,
      getRequirements: async (c): Promise<PaymentRequirements | { status: 400 | 404 | 409; code: string }> => {
        try {
          return await quoteFor(await parseBody(c), presentedRef(c));
        } catch (e) {
          if (e instanceof HttpError && e.status !== 502) return { status: e.status, code: e.code, ...(e.detail ? { message: e.detail } : {}) };
          throw e;
        }
      },
    }),
    async (c) => {
      const jobId = await parseBody(c);
      const { paymentRef } = c.get("payment");
      return withJobLock(jobId, async () => {
        const job = await loadJob(jobId);
        const win = winnerOf(job);
        const { started, mine, done } = await printState(job);
        if (started && !mine) throw new HttpError(409, "ALREADY_PRINTING");
        if (started && started.ref !== paymentRef) throw new HttpError(409, "ALREADY_PAID");
        if (!started) await d.board.markPrinting({ jobId, manufacturer: cfg.address, paymentRef });

        const { manifest, manifestHash, fab } = await exportFab(win.layoutHash);
        if (!done) finishLater(jobId, fab, manifestHash);
        return c.json({ jobId, status: done ? "done" : "printing", manifestHash, fab: { files: fab.map(({ name, sha256, hash }) => ({ name, sha256, hash })) }, manifest });
      });
    },
  );

  // After a restart: finish every print this manufacturer started and never completed. Returns how many it picked up.
  // A job whose export fails is logged and skipped: one bad layout must not strand every other paid print.
  async function resume(): Promise<number> {
    let n = 0;
    for (const job of await d.board.listJobs()) {
      const { mine, done } = await printState(job);
      if (job.state !== "Printing" || !mine || done || completing.has(job.jobId)) continue;
      if (!cfg.simulate) {
        // A real machine cannot tell whether it already cut this board before the restart (re-exported Gerbers differ byte
        // for byte), so it is never restarted automatically: a second cut would ruin the stock. The operator settles it.
        console.error(`resume: job ${job.jobId} was printing when this agent stopped; NOT restarting a real machine automatically. Check the bed, then re-run it or mark it done by hand.`);
        continue;
      }
      try {
        const { manifestHash, fab } = await exportFab(winnerOf(job).layoutHash);
        finishLater(job.jobId, fab, manifestHash);
        n++;
      } catch (e) {
        console.error(`resume: job ${job.jobId} could not be resumed:`, e instanceof HttpError ? e.code : e);
      }
    }
    return n;
  }

  // Resolves when every background print has finished (used by tests and by graceful shutdown).
  async function settled(): Promise<void> {
    while (completing.size > 0) await Promise.allSettled([...completing.values()]);
  }

  return { app, deps: d, resume, settled };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
