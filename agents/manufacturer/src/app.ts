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
//
//   GET /print/:jobId/status   no payment: { jobId, state: queued|printing|milled|done|failed, progress? } from the journal and the
//                              machine's progress reports
//
// A REAL machine also has a journal (journal.ts) of how far each board got: `started` before the machine is called, `milled` the
// moment the cut is reported finished (before the photo), `done` with the photo's hash before the board is told. A restart reads
// it: a job never started is printed, a milled one only gets its photo, a done one is only marked done, and one that is merely
// `started` is left for the operator (the board may be on the bed, half cut). Prints on a real machine run one at a time.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canMake, canonicalBytes, checkOrder, Draft, orderOf, rejects, decodeHeader, hashBytes, HEADERS, RateCard, RemoteError, Report, Rules,
  type Address, type FilesPort, type Hex, type JobBoardPort, type JobView, type PaymentRequirements, type PaymentVerifierPort, type RegistryPort,
} from "@fabswarm/core";
import { MAX_TIMEOUT_SECONDS as MAX_X402_TIMEOUT, requireX402Payment, x402PaymentRefOf, type RequireX402PaymentOptions } from "@fabswarm/adapter-x402";
import { requirePayment, type PaidEnv, type PaymentClaims, type PaymentGate } from "@fabswarm/core/server";
import type { RunOptions, RunResult } from "@fabswarm/pipeline-client";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { PrintJournal } from "./journal.ts";
import { buildQuote } from "./quote.ts";

export interface ManufacturerConfig {
  name: string; // registry name, e.g. "mill.fabswarm.eth"
  address: Address; // the identity the job board records print events under
  cheat: number; // 1 = honest. The SIMULATED demo manufacturer charges 1.4x its own rate card.
  simulate: boolean; // no real machine: "print" by waiting printSeconds
  printSeconds: number;
}

// What a machine reports while it works. `phase: "photo"` (the cut is finished, the photo is next) is the moment the manufacturer
// journals the board as milled. The other fields are for the status endpoint only; a machine may leave any of them out.
export interface MachineProgress {
  phase: string;
  op?: string | undefined;
  opIndex?: number | undefined;
  opCount?: number | undefined;
  acked?: number | undefined;
  total?: number | undefined;
}

// What the manufacturer tells the machine about this print.
export interface PrintContext {
  jobId: number;
  signal?: AbortSignal; // aborted by stop(): a machine that can stop safely should
  onProgress?: (p: MachineProgress) => void;
}

// A real machine (phase 4). Given the fab files, it prints and returns the hash of a photo of the finished board.
// A machine written against the old interface, `print(fab)`, still works: it just ignores the context.
export interface Machine {
  print(fab: { name: string; bytes: Uint8Array }[], ctx: PrintContext): Promise<Hex>;
  // Optional: take only the photo of a board that was already milled (after a restart between the cut and the photo). Without it
  // such a job is left for the operator; it is never milled a second time.
  takePhoto?(ctx: PrintContext): Promise<Hex>;
}

// x402 mode: the print is paid by a signed Hedera transfer that the facilitator settles BEFORE the print starts (settleFirst:
// a print and the on-chain markPrinting must not begin unpaid). claims must be the durable store, ONE per payTo.
export type ManufacturerX402 = Pick<RequireX402PaymentOptions, "facilitator" | "network" | "assetId" | "claims" | "handlerBudgetSeconds" | "txStatus" | "confirmSettlement">;

export interface ManufacturerDeps {
  board: JobBoardPort;
  registry: RegistryPort;
  files: FilesPort;
  paymentVerifier?: PaymentVerifierPort; // the phase-1 / chain ledger path; exactly one of this (with claims) and x402
  claims?: PaymentClaims;
  x402?: ManufacturerX402;
  gate?: PaymentGate; // an adapter's own payment gate (x402 on Tachi, settled BEFORE the print); pass network and asset with it
  runPipeline: (args: string[], opts: RunOptions) => Promise<RunResult>;
  image: string;
  sleep: (ms: number) => Promise<void>;
  machine?: Machine;
  journal?: PrintJournal; // default: in memory only. A real machine must be given a journal file (PrintJournal.open(path)).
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

const ROOT = "fabswarm.eth";
const LISTED = "eth.fabswarm.manufacturers";
const RATECARD = "eth.fabswarm.pcb.ratecard";
const RULES = "eth.fabswarm.pcb.rules";
const PAYEE = "eth.fabswarm.hedera-account";
const sameAddr = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function createManufacturer(cfg: ManufacturerConfig, d: ManufacturerDeps) {
  if ([d.x402, d.gate, d.paymentVerifier && d.claims].filter(Boolean).length !== 1 || ((d.x402 || d.gate) && (d.paymentVerifier || d.claims))) {
    throw new Error("createManufacturer: give exactly one of x402, gate, or paymentVerifier together with claims");
  }
  if (!cfg.simulate && !d.machine) throw new Error("no machine configured: run with --simulate, or pass a machine");
  if (!Number.isFinite(cfg.cheat) || cfg.cheat <= 0) throw new RangeError(`cheat must be a positive finite number, got ${cfg.cheat}`);
  const app = new Hono<PaidEnv>();
  const completing = new Map<number, Promise<void>>();
  const journal = d.journal ?? PrintJournal.open(null);
  const live = new Map<number, { progress?: Progress; failed?: string }>(); // what this process knows: last progress, why it failed
  const aborts = new Set<AbortController>();

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ code: err.code }, err.status);
    if (err instanceof RemoteError) return c.json({ code: "UPSTREAM_ERROR" }, 502);
    // Name and stack with every URL removed: an RPC URL carries its API key (see errorLabel); never the error object itself.
    console.error(`unexpected error: ${scrubUrls(err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : String(err))}`);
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
    if (d.x402) return x402PaymentRefOf(sig); // the Hedera transaction id, which is also what the handler gets as paymentRef
    if (d.gate) return d.gate.refOf(sig);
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
      network: d.x402?.network ?? d.network ?? "local", asset: d.x402?.assetId ?? d.asset ?? "HBAR", order, jobRules: jobRules.data,
    });
  }

  // Gerber + drill files for the winning layout, made offline in the pipeline image and stored by hash.
  async function exportFab(layoutHash: Hex) {
    const layout = await fetchChecked(layoutHash);
    const base = d.workDir ?? tmpdir();
    await mkdir(base, { recursive: true });
    const dir = await mkdtemp(join(base, "fabswarm-print-"));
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

  const liveOf = (jobId: number) => {
    let l = live.get(jobId);
    if (!l) live.set(jobId, (l = {}));
    return l;
  };

  // One board at a time on a real machine; a job waiting its turn is "queued" and not yet in the journal.
  let machineChain: Promise<unknown> = Promise.resolve();
  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = machineChain.catch(() => {}).then(fn);
    machineChain = run;
    return run;
  }

  // Write a journal step; the journal moves forward only, so reaching a state it is already at or past is a no-op.
  function reach(jobId: number, to: "started" | "milled" | "done", photoHash?: Hex): void {
    const cur = journal.get(jobId)?.state;
    if (cur !== undefined && cur !== "failed-before-motion" && STEPS.indexOf(cur) >= STEPS.indexOf(to)) return;
    if (to === "started") journal.started(jobId);
    else if (to === "milled") journal.milled(jobId);
    else journal.done(jobId, photoHash!);
  }
  // A journal write that must not stop the print (the board is already cut or photographed): logged loudly instead.
  function attempt(jobId: number, to: "milled" | "done", photoHash?: Hex): boolean {
    try {
      reach(jobId, to, photoHash);
      return true;
    } catch (e) {
      console.error(`job ${jobId}: could not write '${to}' to the print journal: ${e instanceof Error ? e.message : String(e)}. A restart may not know how far this board got: check the machine bed before restarting.`);
      return false;
    }
  }

  type Decision =
    | { kind: "print" }
    | { kind: "photo" }
    | { kind: "mark"; photoHash: Hex }
    | { kind: "refuse"; reason: string };

  // What to do with a job whose print this manufacturer started: from the journal, never from a guess about the bed.
  // `fresh`: this very request just marked the job started on the board, so the machine cannot have seen it yet.
  function decide(jobId: number, fresh: boolean): Decision {
    const e = journal.get(jobId);
    if (e?.state === "done") return { kind: "mark", photoHash: e.photoHash! };
    if (cfg.simulate) return { kind: "print" }; // nothing real to protect: re-run the simulated wait
    if (!e) {
      if (fresh || journal.legacyScanned) return { kind: "print" }; // the machine was never told about this board
      return { kind: "refuse", reason: "the print journal is new, so it cannot tell whether the machine had already started this job (it may have been printing before the journal existed)" };
    }
    if (e.state === "started") return { kind: "refuse", reason: "the print journal says the machine had started it" };
    if (e.state === "failed-before-motion") {
      return { kind: "refuse", reason: `the print failed before any motion (${e.error}): check the bed, then release it with \`pnpm -F @fabswarm/manufacturer journal release ${jobId} --bed-checked\`` };
    }
    if (d.machine?.takePhoto) return { kind: "photo" };
    return { kind: "refuse", reason: "the print journal says it was milled (the cut finished) but not photographed, and this machine cannot take the photo on its own" };
  }

  // Not restarted: say so loudly, once per decision, and remember it for the status endpoint.
  function refuse(jobId: number, reason: string): void {
    console.error(`resume: job ${jobId}: ${reason}; NOT restarting a real machine automatically (a board may be on the bed or half cut). Check the bed, then re-run it or attach the photo and mark it done by hand.`);
    const l = liveOf(jobId);
    l.failed ??= "NEEDS_OPERATOR";
  }

  class Failure extends Error {
    readonly code: string;
    constructor(code: string, cause: unknown) {
      super(code, { cause });
      this.code = code;
    }
  }

  // Runs one piece of work to the end: the print (or the photo, or just the board update) and then PrintDone on the board.
  async function execute(jobId: number, work: Work, signal: AbortSignal): Promise<void> {
    const l = liveOf(jobId);
    let ref: Hex;
    if (work.kind === "mark") {
      ref = work.photoHash;
    } else {
      if (work.kind === "photo") {
        ref = await enqueue(async () => {
          try {
            return await d.machine!.takePhoto!({ jobId, signal });
          } catch (e) {
            throw new Failure("PHOTO_FAILED", e);
          }
        });
      } else if (cfg.simulate) {
        try {
          reach(jobId, "started");
        } catch (e) {
          throw new Failure("JOURNAL_FAILED", e);
        }
        l.progress = { phase: "printing" };
        try {
          await d.sleep(cfg.printSeconds * 1000);
        } catch (e) {
          throw new Failure("PRINT_FAILED", e);
        }
        ref = work.manifestHash;
      } else {
        ref = await enqueue(async () => {
          if (signal.aborted) throw new Failure("ABORTED", undefined);
          // On disk BEFORE the machine hears about the board: no record means the machine never saw it. If this cannot be
          // written, nothing is cut. A FRESH write of `started` is the only way the machine is ever called: if the job is already
          // in the journal (another request or a resume got to the machine first, maybe cut it and stopped), the decision to
          // print that was made earlier is stale and an operator has to look.
          if (journal.get(jobId) !== undefined) {
            console.error(`job ${jobId}: it is already in the print journal (${journal.get(jobId)!.state}), so the machine is NOT being started again for it: another request got to the machine first and the board may be on the bed or half cut. Check the bed, then re-run it or attach the photo and mark it done by hand.`);
            throw new Failure("ALREADY_JOURNALED", undefined);
          }
          try {
            journal.started(jobId);
          } catch (e) {
            console.error(`job ${jobId}: could not write 'started' to the print journal, so the machine is NOT being started: ${e instanceof Error ? e.message : String(e)}`);
            throw new Failure("JOURNAL_FAILED", e);
          }
          l.progress = { phase: "starting" };
          const onProgress = (p: MachineProgress) => {
            try {
              const clean = cleanProgress(p);
              if (clean) l.progress = clean;
              // Synchronous and durable: the machine only moves on to the photo once this returns.
              if (p?.phase === "photo" || p?.phase === "done") attempt(jobId, "milled");
            } catch (e) {
              console.error(`job ${jobId}: progress handling failed:`, errorLabel(e));
            }
          };
          try {
            return await d.machine!.print(work.fab, { jobId, signal, onProgress });
          } catch (e) {
            const code = errorCode(e, "PRINT_FAILED");
            // The driver proved nothing was sent to the machine: journal it, so after an operator's look at the bed the paid job
            // can be released and printed again. Anything else stays `started` and needs the operator anyway.
            if ((e as { motion?: unknown } | null)?.motion === "none") {
              try {
                journal.failedBeforeMotion(jobId, code);
                console.error(`job ${jobId}: the print failed before any motion (${code}); the board is untouched. Check the bed, then: pnpm -F @fabswarm/manufacturer journal release ${jobId} --bed-checked`);
              } catch (je) {
                console.error(`job ${jobId}: could not record 'failed-before-motion' in the print journal: ${je instanceof Error ? je.message : String(je)}`);
              }
            }
            throw new Failure(code, e);
          }
        });
      }
      // The machine returned, so the cut is finished even if it never said so; the photo hash is kept before the board is told.
      attempt(jobId, "milled");
      attempt(jobId, "done", ref);
    }
    try {
      await d.board.markDone({ jobId, manufacturer: cfg.address, photoHash: ref });
    } catch (e) {
      throw new Failure("MARK_DONE_FAILED", e);
    }
  }

  // The work runs in the background; its completion is the PrintDone event on the board.
  function startWork(jobId: number, work: Work): void {
    if (completing.has(jobId)) return;
    const ctl = new AbortController();
    aborts.add(ctl);
    const l = liveOf(jobId);
    delete l.failed;
    const p = (async () => {
      try {
        await execute(jobId, work, ctl.signal);
      } catch (e) {
        l.failed = e instanceof Failure ? (e.code === "ALREADY_JOURNALED" ? "NEEDS_OPERATOR" : e.code) : "PRINT_FAILED";
        console.error(`print of job ${jobId} did not complete:`, errorLabel(e));
      } finally {
        completing.delete(jobId);
        aborts.delete(ctl);
      }
    })();
    completing.set(jobId, p);
  }

  // Decide from the journal what a job whose print this manufacturer started needs, and start it.
  function proceed(jobId: number, fresh: boolean, fab: Fab[], manifestHash: Hex): void {
    if (completing.has(jobId)) return;
    const dec = decide(jobId, fresh);
    if (dec.kind === "refuse") return refuse(jobId, dec.reason);
    startWork(jobId, dec.kind === "print" ? { kind: "print", fab, manifestHash } : dec);
  }

  app.get("/print/:jobId/status", (c) => {
    const raw = c.req.param("jobId");
    const jobId = Number(raw);
    if (!/^[1-9]\d{0,15}$/.test(raw) || !Number.isSafeInteger(jobId)) throw new HttpError(400, "BAD_REQUEST");
    const l = live.get(jobId);
    const e = journal.get(jobId);
    const active = completing.has(jobId);
    const state: PrintStatus["state"] | null =
      l?.failed || e?.state === "failed-before-motion" ? "failed" : e?.state === "done" ? "done" : e?.state === "milled" ? "milled" : e?.state === "started" ? "printing" : active ? "queued" : null;
    if (state === null) throw new HttpError(404, "NO_PRINT");
    const out: PrintStatus = { jobId, state };
    if (state === "failed") {
      out.milled = e?.state === "milled" || e?.state === "done";
      out.error = l?.failed ?? e?.error ?? "PRINT_FAILED";
    }
    if (l?.progress && state !== "queued") out.progress = l.progress;
    if (e && e.state !== "done" && state !== "failed" && !active) out.interrupted = true;
    return c.json(out);
  });

  const getRequirements = async (c: Context): Promise<PaymentRequirements | { status: 400 | 404 | 409; code: string }> => {
    try {
      return await quoteFor(await parseBody(c), presentedRef(c));
    } catch (e) {
      if (e instanceof HttpError && e.status !== 502) return { status: e.status, code: e.code, ...(e.detail ? { message: e.detail } : {}) };
      throw e;
    }
  };

  const gate = d.x402
    ? requireX402Payment({ ...d.x402, getRequirements, settleFirst: true, maxTimeoutSeconds: MAX_X402_TIMEOUT })
    : d.gate
      ? d.gate.middleware(getRequirements)
      : requirePayment({ claims: d.claims!, verifier: d.paymentVerifier!, getRequirements });

  app.post(
    "/print",
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ code: "TOO_LARGE" }, 413) }),
    gate,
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
        if (!done) proceed(jobId, !started, fab, manifestHash);
        return c.json({ jobId, status: done ? "done" : "printing", manifestHash, fab: { files: fab.map(({ name, sha256, hash }) => ({ name, sha256, hash })) }, manifest });
      });
    },
  );

  // After a restart: finish every print this manufacturer started and never completed. Returns how many it picked up.
  // A job whose export fails is logged and skipped: one bad layout must not strand every other paid print.
  // With a real machine each job is decided from the journal (see decide()); a job that is not safe to continue is logged and left.
  async function resume(): Promise<number> {
    let n = 0;
    const scanning = !cfg.simulate && !journal.legacyScanned;
    let scanned = scanning;
    for (const job of await d.board.listJobs()) {
      const { mine, done } = await printState(job);
      if (job.state !== "Printing" || !mine || done || completing.has(job.jobId)) continue;
      const dec = decide(job.jobId, false);
      if (dec.kind === "refuse") {
        // A job that was already printing before this journal existed is recorded as started, durably: it stays refused on
        // every later restart, not just this one.
        if (scanning && !journal.get(job.jobId)) {
          try {
            journal.started(job.jobId);
          } catch (e) {
            scanned = false; // cannot record it, so the scan is not complete: try again next time
            console.error(`resume: job ${job.jobId}: could not record it in the print journal:`, errorLabel(e));
          }
        }
        refuse(job.jobId, dec.reason);
        continue;
      }
      try {
        if (dec.kind === "print") {
          const { manifestHash, fab } = await exportFab(winnerOf(job).layoutHash);
          startWork(job.jobId, { kind: "print", fab, manifestHash });
        } else {
          startWork(job.jobId, dec);
        }
        n++;
      } catch (e) {
        console.error(`resume: job ${job.jobId} could not be resumed:`, errorLabel(e));
      }
    }
    if (scanned) {
      try {
        journal.markLegacyScanned();
      } catch (e) {
        console.error("resume: could not mark the print journal as scanned:", errorLabel(e));
      }
    }
    return n;
  }

  // Resolves when every background print has finished (used by tests and by graceful shutdown).
  async function settled(): Promise<void> {
    while (completing.size > 0) await Promise.allSettled([...completing.values()]);
  }

  // Tells every print in flight to stop (graceful shutdown). A print that is stopped stays journaled as it was.
  function stop(): void {
    for (const c of aborts) c.abort();
  }

  return { app, deps: d, journal, resume, settled, stop };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

type Fab = { name: string; bytes: Uint8Array };
type Work = { kind: "print"; fab: Fab[]; manifestHash: Hex } | { kind: "photo" } | { kind: "mark"; photoHash: Hex };
const STEPS = ["started", "milled", "done"] as const;

// What GET /print/:jobId/status answers. Nothing here comes from the payment or the machine's own text.
interface Progress { phase: string; op?: string; opIndex?: number; opCount?: number; acked?: number; total?: number }
interface PrintStatus {
  jobId: number;
  state: "queued" | "printing" | "milled" | "done" | "failed";
  progress?: Progress;
  milled?: boolean; // failed: had the cut already finished?
  error?: string; // failed: a code, never the error text
  interrupted?: true; // the journal has the job but no print of it is running in this process: an operator must look
}

// Only known fields, clipped, finite: whatever else a machine reports stays out of the API.
function cleanProgress(p: unknown): Progress | undefined {
  if (typeof p !== "object" || p === null) return undefined;
  const r = p as Record<string, unknown>;
  if (typeof r.phase !== "string") return undefined;
  const out: Progress = { phase: r.phase.slice(0, 32) };
  if (typeof r.op === "string") out.op = r.op.slice(0, 32);
  for (const k of ["opIndex", "opCount", "acked", "total"] as const) {
    const v = r[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = v;
  }
  return out;
}

// A machine error's own code (UNSAFE_TOOLPATH, ...) is safe to show; its message is not.
// What a log may say about an error: its code (or its name when it has none), then the same for its cause, e.g.
// "MARK_DONE_FAILED <- RPC_ERROR <- HttpRequestError". NEVER the message, the stack or the error object: a hosted RPC URL carries
// its API key in the path, viem writes `URL: <url>` into its messages, and Node's util.inspect (console.error) prints a
// non-enumerable `cause` too. Callers log this string, not the error.
export function errorLabel(e: unknown, depth = 0): string {
  let own: string;
  if (e instanceof Error || (typeof e === "object" && e !== null)) {
    const o = e as { code?: unknown; name?: unknown };
    own = typeof o.code === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(o.code) ? o.code : typeof o.name === "string" && /^\w{1,60}$/.test(o.name) ? o.name : "Error";
  } else own = typeof e;
  const cause = (e as { cause?: unknown } | null | undefined)?.cause;
  return cause !== undefined && cause !== null && depth < 4 ? `${own} <- ${errorLabel(cause, depth + 1)}` : own;
}

const scrubUrls = (text: string): string => text.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`)\]]+/gi, "<url redacted>");

function errorCode(e: unknown, fallback: string): string {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(c) ? c : fallback;
}
