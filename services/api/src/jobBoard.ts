// The phase-1 job board: the same rules the JobBoard contract enforces in phase 2 (HLD §11.2), with the same
// function names and error codes, so the contract can replace it behind JobBoardPort.
//   commit before commitDl · reveal in [commitDl, revealDl) matching the commitment · verifier scores before
//   scoreDl · smallest passing area wins (tie → earlier reveal) · finalize pays escrow → winner · refund
//   returns it when nothing passed · print events only after finalize.
import { commitment, type Address, type BoardEvent, type Hex, type JobBoardPort, type JobState, type JobView } from "@fabswarm/core";
import { tx, type Db } from "./db.ts";
import { ApiError } from "./errors.ts";
import { appendEvent, eventsSince } from "./events.ts";
import { account, escrowAccount, type LocalLedger } from "./ledger.ts";

export type BoardCode =
  | "NO_JOB"
  | "BAD_DEADLINES"
  | "COMMIT_CLOSED"
  | "ALREADY_COMMITTED"
  | "REVEAL_WINDOW"
  | "COMMIT_MISMATCH"
  | "ALREADY_REVEALED"
  | "NOT_VERIFIER"
  | "NOT_REVEALED"
  | "ALREADY_SCORED"
  | "SCORE_CLOSED"
  | "TOO_EARLY"
  | "NO_PASS"
  | "HAS_PASS"
  | "SETTLED"
  | "NOT_FINALIZED";

export class BoardError extends ApiError {
  constructor(code: BoardCode) {
    super(code === "NO_JOB" ? 404 : 409, code);
  }
}

interface JobRow {
  job_id: number;
  client: string;
  bounty: number;
  draft_hash: string;
  rules_hash: string;
  commit_dl: number;
  reveal_dl: number;
  score_dl: number;
  settled: string | null;
  winner: string | null;
  best_designer: string | null;
  best_area: number | null;
  best_order: number | null;
}

export interface BoardConfig {
  verifier: Address;
  now: () => number; // unix seconds
}

const lower = <T extends string>(s: T) => s.toLowerCase() as T;
const ZERO = "0x0000000000000000000000000000000000000000"; // "no verifier": nobody can score

export class LocalJobBoard implements JobBoardPort {
  private readonly db: Db;
  private readonly ledger: LocalLedger;
  private readonly cfg: BoardConfig;

  constructor(db: Db, ledger: LocalLedger, cfg: BoardConfig) {
    this.db = db;
    this.ledger = ledger;
    this.cfg = cfg;
  }

  async postJob(p: { client: Address; draftHash: Hex; rulesHash: Hex; bounty: number; commitDl: number; revealDl: number; scoreDl: number }) {
    const now = this.cfg.now();
    if (!(now < p.commitDl && p.commitDl < p.revealDl && p.revealDl < p.scoreDl)) throw new BoardError("BAD_DEADLINES");
    return tx(this.db, () => {
      const client = account(p.client);
      const r = this.db
        .prepare("INSERT INTO jobs (client, bounty, draft_hash, rules_hash, commit_dl, reveal_dl, score_dl) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(client, p.bounty, lower(p.draftHash), lower(p.rulesHash), p.commitDl, p.revealDl, p.scoreDl);
      const jobId = Number(r.lastInsertRowid);
      this.ledger.transfer(client, escrowAccount(jobId), p.bounty, "bounty", { jobId });
      const e = appendEvent(this.db, "JobPosted", jobId, {
        client, bounty: p.bounty, draftHash: lower(p.draftHash), rulesHash: lower(p.rulesHash),
        commitDl: p.commitDl, revealDl: p.revealDl, scoreDl: p.scoreDl,
      });
      return { jobId, txRef: ref(e) };
    });
  }

  async commit(p: { jobId: number; designer: Address; commitment: Hex }) {
    return tx(this.db, () => {
      const job = this.job(p.jobId);
      const designer = account(p.designer);
      if (this.cfg.now() >= job.commit_dl) throw new BoardError("COMMIT_CLOSED");
      if (this.db.prepare("SELECT 1 FROM commits WHERE job_id = ? AND designer = ?").get(p.jobId, designer)) throw new BoardError("ALREADY_COMMITTED");
      this.db.prepare("INSERT INTO commits (job_id, designer, commitment) VALUES (?, ?, ?)").run(p.jobId, designer, lower(p.commitment));
      return { txRef: ref(appendEvent(this.db, "Committed", p.jobId, { designer, commitment: lower(p.commitment) })) };
    });
  }

  async reveal(p: { jobId: number; designer: Address; layoutHash: Hex; salt: Hex }) {
    return tx(this.db, () => {
      const job = this.job(p.jobId);
      const designer = account(p.designer) as Address;
      const now = this.cfg.now();
      if (now < job.commit_dl || now >= job.reveal_dl) throw new BoardError("REVEAL_WINDOW");
      const c = this.db.prepare("SELECT commitment FROM commits WHERE job_id = ? AND designer = ?").get(p.jobId, designer);
      if (!c || commitment(p.jobId, designer, lower(p.layoutHash), lower(p.salt)) !== c.commitment) throw new BoardError("COMMIT_MISMATCH");
      if (this.db.prepare("SELECT 1 FROM reveals WHERE job_id = ? AND designer = ?").get(p.jobId, designer)) throw new BoardError("ALREADY_REVEALED");
      const order = Number(this.db.prepare("SELECT COUNT(*) AS n FROM reveals WHERE job_id = ?").get(p.jobId)?.n ?? 0) + 1;
      this.db.prepare("INSERT INTO reveals (job_id, designer, layout_hash, ord) VALUES (?, ?, ?, ?)").run(p.jobId, designer, lower(p.layoutHash), order);
      return { txRef: ref(appendEvent(this.db, "Revealed", p.jobId, { designer, layoutHash: lower(p.layoutHash), order })) };
    });
  }

  async postScore(p: { jobId: number; designer: Address; pass: boolean; areaMm2: number; reportHash: Hex; verifier: Address }) {
    return tx(this.db, () => {
      const job = this.job(p.jobId);
      const designer = account(p.designer);
      const verifier = account(this.cfg.verifier);
      if (verifier === ZERO || account(p.verifier) !== verifier) throw new BoardError("NOT_VERIFIER");
      if (this.cfg.now() >= job.score_dl) throw new BoardError("SCORE_CLOSED");
      const rev = this.db.prepare("SELECT ord FROM reveals WHERE job_id = ? AND designer = ?").get(p.jobId, designer);
      if (!rev) throw new BoardError("NOT_REVEALED");
      if (this.db.prepare("SELECT 1 FROM scores WHERE job_id = ? AND designer = ?").get(p.jobId, designer)) throw new BoardError("ALREADY_SCORED");
      this.db
        .prepare("INSERT INTO scores (job_id, designer, pass, area_mm2, report_hash) VALUES (?, ?, ?, ?, ?)")
        .run(p.jobId, designer, p.pass ? 1 : 0, p.areaMm2, lower(p.reportHash));
      const order = Number(rev.ord);
      const better =
        job.best_area === null || p.areaMm2 < job.best_area || (p.areaMm2 === job.best_area && order < (job.best_order ?? Infinity));
      if (p.pass && better) {
        this.db.prepare("UPDATE jobs SET best_designer = ?, best_area = ?, best_order = ? WHERE job_id = ?").run(designer, p.areaMm2, order, p.jobId);
      }
      const data = { designer, pass: p.pass, areaMm2: p.areaMm2, reportHash: lower(p.reportHash) };
      return { txRef: ref(appendEvent(this.db, "Scored", p.jobId, data)) };
    });
  }

  async finalize(p: { jobId: number; caller: Address }) {
    return tx(this.db, () => {
      const job = this.job(p.jobId);
      if (job.settled) throw new BoardError("SETTLED");
      if (this.cfg.now() < job.score_dl) throw new BoardError("TOO_EARLY");
      if (!job.best_designer) throw new BoardError("NO_PASS");
      const winner = job.best_designer as Address;
      this.ledger.transfer(escrowAccount(p.jobId), winner, job.bounty, "award", { jobId: p.jobId });
      this.db.prepare("UPDATE jobs SET settled = 'finalized', winner = ? WHERE job_id = ?").run(winner, p.jobId);
      return { winner, txRef: ref(appendEvent(this.db, "Finalized", p.jobId, { winner, bounty: job.bounty, caller: account(p.caller) })) };
    });
  }

  async refund(p: { jobId: number; caller: Address }) {
    return tx(this.db, () => {
      const job = this.job(p.jobId);
      if (job.settled) throw new BoardError("SETTLED");
      if (this.cfg.now() < job.score_dl) throw new BoardError("TOO_EARLY");
      if (job.best_designer) throw new BoardError("HAS_PASS");
      this.ledger.transfer(escrowAccount(p.jobId), job.client, job.bounty, "refund", { jobId: p.jobId });
      this.db.prepare("UPDATE jobs SET settled = 'refunded' WHERE job_id = ?").run(p.jobId);
      return { txRef: ref(appendEvent(this.db, "Refunded", p.jobId, { client: job.client, bounty: job.bounty, caller: account(p.caller) })) };
    });
  }

  // Open to anyone, as on the contract: readers trust only events from a manufacturer listed in the registry.
  async markPrinting(p: { jobId: number; manufacturer: Address; paymentRef: string }) {
    return this.print(p.jobId, "PrintStarted", account(p.manufacturer), p.paymentRef, { paymentRef: p.paymentRef });
  }

  async markDone(p: { jobId: number; manufacturer: Address; photoHash: Hex }) {
    return this.print(p.jobId, "PrintDone", account(p.manufacturer), lower(p.photoHash), { photoHash: lower(p.photoHash) });
  }

  async getJob(jobId: number): Promise<JobView> {
    return this.view(this.job(jobId));
  }

  async listJobs(): Promise<JobView[]> {
    const rows = this.db.prepare("SELECT * FROM jobs ORDER BY job_id DESC").all() as unknown as JobRow[];
    return rows.map((r) => this.view(r));
  }

  async events(sinceSeq: number): Promise<BoardEvent[]> {
    return eventsSince(this.db, sinceSeq);
  }

  private print(jobId: number, type: "PrintStarted" | "PrintDone", manufacturer: string, refValue: string, data: Record<string, unknown>) {
    return tx(this.db, () => {
      const job = this.job(jobId);
      if (job.settled !== "finalized") throw new BoardError("NOT_FINALIZED");
      this.db.prepare("INSERT INTO prints (job_id, type, manufacturer, ref) VALUES (?, ?, ?, ?)").run(jobId, type, manufacturer, refValue);
      return { txRef: ref(appendEvent(this.db, type, jobId, { manufacturer, ...data })) };
    });
  }

  private job(jobId: number): JobRow {
    const r = this.db.prepare("SELECT * FROM jobs WHERE job_id = ?").get(jobId);
    if (!r) throw new BoardError("NO_JOB");
    return r as unknown as JobRow;
  }

  private view(j: JobRow): JobView {
    const id = j.job_id;
    const all = <T>(sql: string) => this.db.prepare(sql).all(id) as unknown as T[];
    const prints = all<{ type: "PrintStarted" | "PrintDone"; manufacturer: string; ref: string }>(
      "SELECT type, manufacturer, ref FROM prints WHERE job_id = ? ORDER BY seq",
    );
    return {
      jobId: id,
      client: j.client as Address,
      bounty: j.bounty,
      draftHash: j.draft_hash as Hex,
      rulesHash: j.rules_hash as Hex,
      commitDl: j.commit_dl,
      revealDl: j.reveal_dl,
      scoreDl: j.score_dl,
      state: this.state(j, prints),
      commits: all<{ designer: Address }>("SELECT designer FROM commits WHERE job_id = ? ORDER BY rowid").map((r) => r.designer),
      reveals: all<{ designer: Address; layout_hash: Hex; ord: number }>(
        "SELECT designer, layout_hash, ord FROM reveals WHERE job_id = ? ORDER BY ord",
      ).map((r) => ({ designer: r.designer, layoutHash: r.layout_hash, order: r.ord })),
      scores: all<{ designer: Address; pass: number; area_mm2: number; report_hash: Hex }>(
        "SELECT designer, pass, area_mm2, report_hash FROM scores WHERE job_id = ? ORDER BY rowid",
      ).map((r) => ({ designer: r.designer, pass: r.pass === 1, areaMm2: r.area_mm2, reportHash: r.report_hash })),
      winner: (j.winner as Address | null) ?? null,
      prints: prints.map((p) => ({ type: p.type, manufacturer: p.manufacturer as Address, ref: p.ref })),
    };
  }

  private state(j: JobRow, prints: { type: string }[]): JobState {
    if (j.settled === "refunded") return "Refunded";
    if (j.settled === "finalized") {
      if (prints.some((p) => p.type === "PrintDone")) return "Done";
      if (prints.some((p) => p.type === "PrintStarted")) return "Printing";
      return "Finalized";
    }
    const now = this.cfg.now();
    if (now < j.commit_dl) return "Commit";
    if (now < j.reveal_dl) return "Reveal";
    return "Scoring";
  }
}

const ref = (e: BoardEvent) => `E-${e.seq}`;
