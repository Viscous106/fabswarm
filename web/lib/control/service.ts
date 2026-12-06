// The control panel's server side: every click arrives here as an Action, is guarded, goes to the kit's CLIENT
// functions, and comes back as a plain result for the page. Nothing here runs in the browser.
//
// What it guarantees (each has a test):
//   - no action reaches the kit unless controls are on, the request is local and same-origin, and the CSRF token matches
//   - a payment is only ever made by the kit's payAndPrint, which re-verifies the quote and checks the budget; the
//     kit's refusals (BudgetError, "does not verify") are returned word for word
//   - nothing from the env file (the client key and every other secret) leaves in a result, the log or the run state:
//     all text is redacted, and only messages are returned, never stacks
import { BudgetError, type PrintPurchase, type Policy, type QuoteEntry } from "@fabswarm/agent-kit";
import type { Draft, Hex, JobView } from "@fabswarm/core";
import { formatHbar } from "../money.ts";
import { describeOrder } from "../order.ts";
import { AutopilotBusy, AutopilotRunner, type AutopilotParams, type RunState } from "./autopilot.ts";
import { countdownText, jobClock } from "./clock.ts";
import { parsePostForm, type FieldErrors } from "./forms.ts";
import { authorize, controlsEnabled, checkLocal, publicMode, type Denial, type HeaderBag } from "./guard.ts";
import { buildDraft } from "./presets.ts";
import { summarizeQuotes } from "./quoteTable.ts";
import { redact } from "./secrets.ts";

export interface KitSnapshot {
  policy: Policy;
  spentToday: number;
  remainingToday: number;
  unresolved: string[];
  home: string;
  fault: string | null; // why the kit cannot spend (unreadable state, home locked), when it cannot
  library: Hex | null;
}

export interface Kit {
  clientAddress: string; // public: it is on every job the client posts
  snapshot(): Promise<KitSnapshot>;
  postJob(draft: Draft, bountyTinybar: number, windowMinutes: number): Promise<{ jobId: number; txRef: string; commitDl: number; revealDl: number; scoreDl: number }>;
  getJob(jobId: number): Promise<JobView>;
  finalize(jobId: number): Promise<{ winner: string; txRef: string }>;
  refund(jobId: number): Promise<{ txRef: string }>;
  getQuotes(jobId: number): Promise<QuoteEntry[]>;
  payAndPrint(jobId: number, manufacturer: string): Promise<PrintPurchase>;
  // With PrintEscrow / Ratings next to the board (chain mode): release the print's lock after PrintDone, and rate the job.
  // Optional: a kit without them (phase 1, older hosts) answers that they are not configured.
  releasePrint?(jobId: number): Promise<{ lockId: number; amount: number; payee: string; tx: string }>;
  rateJob?(jobId: number, manufacturer: string, manufacturerScore: number, designerScore: number): Promise<{ lines: string[]; refs: { label: string; value: string }[] }>;
}

export interface Req {
  headers: HeaderBag;
  csrf?: string | null | undefined;
}

export type Action =
  | { type: "postJob"; fields: Record<string, string | undefined> }
  | { type: "finalize"; jobId: string }
  | { type: "refund"; jobId: string }
  | { type: "quotes"; jobId: string }
  | { type: "pay"; jobId: string; manufacturer: string }
  | { type: "release"; jobId: string }
  | { type: "rate"; jobId: string; manufacturer: string; manufacturerScore: string; designerScore: string }
  | { type: "autopilotStart"; fields: Record<string, string | undefined> }
  | { type: "autopilotStop" };

// What a visitor of a public site (PCBX_CONTROL_CODE set) cannot do: the autopilot loops posting and paying, and quotes, paying and printing call the
// manufacturers at the endpoints they published, which are on the team's own machine. Posting, following, finalizing and refunding stay.
// A public visitor's posts are bounded in what they cost the demo wallet (a transaction fee each) and the agents (a pipeline each): a bounty of at least
// 0.1 HBAR, 12 posts an hour and 40 a day for the whole site. The kit's own budget caps bounties only, not fees or the agents' work.
const MIN_PUBLIC_BOUNTY_TINYBAR = 10_000_000;
const MAX_POSTS_PER_HOUR = 12;
const MAX_POSTS_PER_DAY = 40;

const PUBLIC_SITE_REFUSES: Partial<Record<Action["type"], string>> = {
  autopilotStart: "The autopilot is not available on the public site: it posts and pays in a loop.",
  quotes: "Quotes, paying and printing need the manufacturers, who run on the team's own machine. The public site posts jobs and follows them.",
  pay: "Quotes, paying and printing need the manufacturers, who run on the team's own machine. The public site posts jobs and follows them.",
  release: "Releasing a print payment follows paying, which the public site does not offer.",
  rate: "Rating follows a paid print, which the public site does not offer.",
};

export type ActionResult =
  | { ok: true; message: string; jobId?: number; lines?: string[] }
  | { ok: false; code: string; message: string; errors?: FieldErrors };

export interface LogEntry {
  id: number;
  at: number;
  action: string;
  jobId: number | null;
  ok: boolean;
  message: string;
  refs: { label: string; value: string }[]; // payment references, transaction ids
  via: "owner" | "autopilot";
}

export interface ControlDeps {
  env: Record<string, string | undefined>;
  csrfToken: string;
  kit: () => Kit; // may throw when there is no usable key
  secrets: readonly string[];
  now: () => number; // unix seconds
  sleep: (ms: number) => Promise<void>;
}

export type Snapshot = (KitSnapshot & { clientAddress: string; error: null }) | { error: string };

const LOG_LIMIT = 30;
// Finalize on a chain: the contract reads the chain's own clock, and a host clock a second or two ahead of consensus makes
// the board answer TOO_EARLY although the window has closed here. That is worth a few blocks' patience, not an error.
const FINALIZE_RETRIES = 5;
const FINALIZE_RETRY_MS = 1000;
const codeOf = (e: unknown): string | null => (typeof (e as { code?: unknown } | null)?.code === "string" ? (e as { code: string }).code : null);
// Chain mode, as the kit's context decides it: both chain variables are in this process's environment.
const inChainMode = (env: Readonly<Record<string, string | undefined>>): boolean => Boolean(env.PCBX_CHAIN_RPC_URL?.trim() && env.PCBX_JOBBOARD_ADDRESS?.trim());
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createControlService(deps: ControlDeps) {
  const log: LogEntry[] = [];
  let nextLogId = 1;
  const runner = new AutopilotRunner();
  let lastDone: Promise<unknown> = Promise.resolve();
  const clean = (s: string) => redact(s, deps.secrets);

  const note = (e: Omit<LogEntry, "id" | "at" | "message"> & { message: string }) => {
    log.unshift({ ...e, id: nextLogId++, at: deps.now(), message: clean(e.message) });
    log.length = Math.min(log.length, LOG_LIMIT);
  };

  const fail = (code: string, message: string, errors?: FieldErrors): ActionResult => ({ ok: false, code, message: clean(message), ...(errors ? { errors } : {}) });
  const fromError = (e: unknown): ActionResult =>
    e instanceof BudgetError ? fail(`BUDGET_${e.reason}`, e.message) : fail("ERROR", errMsg(e));

  const parseJobId = (s: string): number | null => (/^[1-9][0-9]{0,15}$/.test(s.trim()) ? Number(s) : null);

  // ---- the operations. Each returns a result and logs itself; the autopilot calls the same ones.

  let recentPosts: number[] = []; // unix seconds of the public site's recent post attempts
  async function opPost(fields: Record<string, string | undefined>, via: LogEntry["via"]): Promise<ActionResult & { post?: Awaited<ReturnType<Kit["postJob"]>> }> {
    const kit = deps.kit();
    const snap = await kit.snapshot();
    const form = parsePostForm(fields, { policy: snap.policy, spentToday: snap.spentToday });
    if (!form.ok) return fail("INVALID", "Fix the highlighted fields.", form.errors);
    if (publicMode(deps.env)) {
      if (form.value.bountyTinybar < MIN_PUBLIC_BOUNTY_TINYBAR) return fail("BOUNTY_TOO_SMALL", `On the public site a job's bounty is at least ${formatHbar(MIN_PUBLIC_BOUNTY_TINYBAR)} HBAR.`);
      const t = deps.now();
      recentPosts = recentPosts.filter((x) => t - x < 86400);
      if (recentPosts.filter((x) => t - x < 3600).length >= MAX_POSTS_PER_HOUR || recentPosts.length >= MAX_POSTS_PER_DAY) {
        return fail("TOO_MANY_POSTS", `The public site takes at most ${MAX_POSTS_PER_HOUR} jobs an hour and ${MAX_POSTS_PER_DAY} a day. Try again later.`);
      }
      recentPosts.push(t);
    }
    if (snap.library === null) return fail("NOT_SEEDED", "The registry has no eth.fabswarm.library record: is the API seeded? Run `pnpm seed` with the API up.");
    try {
      const draft = buildDraft(form.value.preset, snap.library, form.value.order, form.value.spec);
      const posted = await kit.postJob(draft, form.value.bountyTinybar, form.value.windowMinutes);
      const message = `Posted job ${posted.jobId}: ${draft.title}, ${describeOrder(form.value.order)}, bounty ${formatHbar(form.value.bountyTinybar)} HBAR, ${form.value.windowMinutes} min per window.`;
      note({ action: "Posted job", jobId: posted.jobId, ok: true, message, refs: [{ label: inChainMode(deps.env) ? "chain tx" : "ledger tx", value: posted.txRef }], via });
      return { ok: true, message, jobId: posted.jobId, post: posted };
    } catch (e) {
      const r = fromError(e);
      note({ action: "Post job", jobId: null, ok: false, message: r.ok ? "" : r.message, refs: [], via });
      return r;
    }
  }

  async function opFinalize(jobIdText: string, via: LogEntry["via"]): Promise<ActionResult> {
    const jobId = parseJobId(jobIdText);
    if (jobId === null) return fail("INVALID", "Give a job number: a positive whole number.");
    try {
      const kit = deps.kit();
      const job = await kit.getJob(jobId);
      const now = deps.now();
      const clock = jobClock(job, now);
      if (clock.stage === "settled") return refuse("SETTLED", `Job ${jobId} is already ${job.state}: it cannot be finalized again.`);
      if (job.scoreDl > now) return refuse("TOO_EARLY", `The score window is still open: it closes in ${countdownText(job.scoreDl - now)}. The board only finalizes after that.`);
      if (!job.scores.some((s) => s.pass)) return refuse("NO_WINNER", `No layout passed, so there is no winner to finalize. Use "Refund bounty" to get the ${formatHbar(job.bounty)} HBAR back.`);
      let waited = 0;
      let fin: Awaited<ReturnType<Kit["finalize"]>>;
      for (;;) {
        try {
          fin = await kit.finalize(jobId);
          break;
        } catch (e) {
          if (codeOf(e) !== "TOO_EARLY") throw e;
          if (waited >= FINALIZE_RETRIES) {
            return refuse("TOO_EARLY", `The chain's clock has not reached the end of the score window yet, even after waiting ${waited} s (this computer's clock is ahead of the chain's). Wait a few seconds and finalize again.`);
          }
          waited++;
          if (waited === 1) note({ action: "Waiting for the chain's clock", jobId, ok: true, message: "The score window has closed here but the chain's clock has not reached it yet; trying again after each block second.", refs: [], via });
          await deps.sleep(FINALIZE_RETRY_MS);
        }
      }
      const message = `Finalized job ${jobId}${waited > 0 ? `, after waiting ${waited} s for the chain's clock` : ""}. Winner ${fin.winner}; the bounty went to them.`;
      note({ action: "Finalized job", jobId, ok: true, message, refs: [{ label: "event", value: fin.txRef }], via });
      return { ok: true, message, jobId };
    } catch (e) {
      return refuse(...codeAndMessage(fromError(e)));
    }
    function refuse(code: string, message: string): ActionResult {
      note({ action: "Finalize job", jobId, ok: false, message, refs: [], via });
      return fail(code, message);
    }
  }

  async function opRefund(jobIdText: string): Promise<ActionResult> {
    const jobId = parseJobId(jobIdText);
    if (jobId === null) return fail("INVALID", "Give a job number: a positive whole number.");
    try {
      const kit = deps.kit();
      const job = await kit.getJob(jobId);
      const clock = jobClock(job, deps.now());
      if (!clock.canRefund) {
        const why = clock.stage === "settled" ? `job ${jobId} is already ${job.state}` : clock.stage === "closed" ? "a layout passed, so finalize it instead" : "the score window is still open";
        note({ action: "Refund bounty", jobId, ok: false, message: `Not refundable: ${why}.`, refs: [], via: "owner" });
        return fail("NOT_REFUNDABLE", `Not refundable: ${why}.`);
      }
      const r = await kit.refund(jobId);
      const message = `Refunded job ${jobId}: the ${formatHbar(job.bounty)} HBAR bounty went back to the client.`;
      note({ action: "Refunded job", jobId, ok: true, message, refs: [{ label: "event", value: r.txRef }], via: "owner" });
      return { ok: true, message, jobId };
    } catch (e) {
      const r = fromError(e);
      note({ action: "Refund bounty", jobId, ok: false, message: r.ok ? "" : r.message, refs: [], via: "owner" });
      return r;
    }
  }

  async function opQuotes(jobIdText: string, via: LogEntry["via"]): Promise<ActionResult & { quotes?: QuoteEntry[] }> {
    const jobId = parseJobId(jobIdText);
    if (jobId === null) return fail("INVALID", "Give a job number: a positive whole number.");
    try {
      const quotes = await deps.kit().getQuotes(jobId);
      const lines = summarizeQuotes(quotes).map(clean);
      const message = `Asked ${quotes.length} manufacturer${quotes.length === 1 ? "" : "s"} for a quote.`;
      note({ action: "Asked for quotes", jobId, ok: true, message: `${message} ${lines.join(" | ")}`, refs: [], via });
      return { ok: true, message, jobId, lines, quotes };
    } catch (e) {
      const r = fromError(e);
      note({ action: "Ask for quotes", jobId, ok: false, message: r.ok ? "" : r.message, refs: [], via });
      return r;
    }
  }

  async function opPay(jobIdText: string, manufacturer: string, via: LogEntry["via"]): Promise<ActionResult & { bought?: PrintPurchase }> {
    const jobId = parseJobId(jobIdText);
    if (jobId === null) return fail("INVALID", "Give a job number: a positive whole number.");
    if (manufacturer.trim() === "") return fail("INVALID", "Say which manufacturer to pay.");
    try {
      // payAndPrint asks for a fresh quote, recomputes it from the rate card, checks the budget, and only then pays.
      const bought = await deps.kit().payAndPrint(jobId, manufacturer);
      const message = `Paid ${formatHbar(bought.amount)} HBAR to ${manufacturer} for job ${jobId}${bought.resumed ? " (an earlier payment was delivered; nothing new was paid)" : ""}. Print status: ${bought.status}.`;
      note({
        action: `Paid ${manufacturer}`, jobId, ok: true, message: bought.warning ? `${message} ${bought.warning}` : message,
        refs: [{ label: "payment", value: bought.paymentRef }], via,
      });
      return { ok: true, message, jobId, bought };
    } catch (e) {
      const r = fromError(e);
      note({ action: `Pay ${manufacturer}`, jobId, ok: false, message: r.ok ? "" : r.message, refs: [], via });
      return r;
    }
  }

  // After PrintDone: release the escrowed payment to the manufacturer (the money moves only now).
  async function opRelease(jobIdText: string, via: LogEntry["via"]): Promise<ActionResult> {
    const jobId = parseJobId(jobIdText);
    if (jobId === null) return fail("INVALID", "Give a job number: a positive whole number.");
    try {
      const kit = deps.kit();
      if (!kit.releasePrint) return fail("NO_ESCROW", "This panel has no print escrow configured (PCBX_ESCROW_ADDRESS): prints are paid directly, nothing to release.");
      const rel = await kit.releasePrint(jobId);
      const message = `Released lock ${rel.lockId}: ${formatHbar(rel.amount)} HBAR to ${rel.payee}.`;
      note({ action: "Released the print payment", jobId, ok: true, message, refs: [{ label: "release tx", value: rel.tx }], via });
      return { ok: true, message, jobId };
    } catch (e) {
      const res = fromError(e);
      note({ action: "Release the print payment", jobId, ok: false, message: res.ok ? "" : res.message, refs: [], via });
      return res;
    }
  }

  // Rate the manufacturer that printed and the winning designer, on chain (only the job's client can, once per job).
  async function opRate(jobIdText: string, manufacturer: string, mScore: string, dScore: string, via: LogEntry["via"]): Promise<ActionResult> {
    const jobId = parseJobId(jobIdText);
    if (jobId === null) return fail("INVALID", "Give a job number: a positive whole number.");
    const score = (s: string) => (/^[1-5]$/.test(s.trim()) ? Number(s) : null);
    const m = score(mScore), d = score(dScore);
    if (m === null || d === null) return fail("BAD_SCORE", "A score is a whole number from 1 to 5.");
    if (!manufacturer.trim()) return fail("BAD_REQUEST", "Name the manufacturer that printed the board.");
    try {
      const kit = deps.kit();
      if (!kit.rateJob) return fail("NO_RATINGS", "This panel has no Ratings contract configured (PCBX_RATINGS_ADDRESS).");
      const out = await kit.rateJob(jobId, manufacturer.trim(), m, d);
      const message = `Rated job ${jobId} on chain.`;
      note({ action: "Rated the job", jobId, ok: true, message: `${message} ${out.lines.join(" | ")}`, refs: out.refs, via });
      return { ok: true, message, jobId, lines: out.lines };
    } catch (e) {
      const res = fromError(e);
      note({ action: "Rate the job", jobId, ok: false, message: res.ok ? "" : res.message, refs: [], via });
      return res;
    }
  }

  async function opAutopilot(fields: Record<string, string | undefined>): Promise<ActionResult> {
    const kit = deps.kit();
    const snap = await kit.snapshot();
    const form = parsePostForm(fields, { policy: snap.policy, spentToday: snap.spentToday });
    if (!form.ok) return fail("INVALID", "Fix the highlighted fields.", form.errors);
    const params: AutopilotParams = { preset: form.value.preset, bountyTinybar: form.value.bountyTinybar, windowMinutes: form.value.windowMinutes };
    const must = <T extends ActionResult>(r: T): T & { ok: true } => {
      if (!r.ok) throw new Error(r.message);
      return r as T & { ok: true };
    };
    try {
      const { state, done } = runner.start(params, {
        now: deps.now,
        sleep: deps.sleep,
        post: async () => {
          const r = must(await opPost(fields, "autopilot"));
          return { jobId: r.jobId!, scoreDl: r.post!.scoreDl };
        },
        getJob: (id) => kit.getJob(id),
        finalize: async (id) => {
          must(await opFinalize(String(id), "autopilot"));
          return { winner: (await kit.getJob(id)).winner };
        },
        quotes: async (id) => must(await opQuotes(String(id), "autopilot")).quotes!,
        pay: async (id, m) => must(await opPay(String(id), m, "autopilot")).bought!,
        release: async (id) => opRelease(String(id), "autopilot"),
        rate: async (id, m, ms, ds) => opRate(String(id), m, String(ms), String(ds), "autopilot"),
      });
      note({ action: "Started the autopilot", jobId: null, ok: true, message: `Run ${state.id}: ${form.value.preset}, bounty ${formatHbar(params.bountyTinybar)} HBAR, ${params.windowMinutes} min per window.`, refs: [], via: "owner" });
      lastDone = done.then((run) => {
        note({ action: "Autopilot ended", jobId: run.jobId, ok: run.status !== "failed", message: `Run ${run.id} ${run.status}. ${run.steps.at(-1)?.text ?? ""}`, refs: [], via: "autopilot" });
      });
      return { ok: true, message: `Autopilot run ${state.id} started. It posts, waits, finalizes, asks for quotes and pays the cheapest verified one.` };
    } catch (e) {
      if (e instanceof AutopilotBusy) return fail("BUSY", e.message);
      throw e;
    }
  }

  const codeAndMessage = (r: ActionResult): [string, string] => (r.ok ? ["ERROR", r.message] : [r.code, r.message]);

  return {
    csrfToken: () => deps.csrfToken,

    // The page itself: needs the flag and a local request, but no token (nothing changes).
    authorizeRead(headers: HeaderBag): Denial | null {
      return authorize({ env: deps.env, headers, mutating: false });
    },

    async handle(req: Req, action: Action): Promise<ActionResult> {
      const denied = authorize({ env: deps.env, headers: req.headers, mutating: true, csrf: req.csrf, expectedCsrf: deps.csrfToken });
      if (denied) return { ok: false, code: denied.code, message: denied.message };
      const refusal = publicMode(deps.env) ? PUBLIC_SITE_REFUSES[action.type] : undefined;
      if (refusal) return fail("PUBLIC_SITE", refusal);
      try {
        switch (action.type) {
          case "postJob": {
            const { post: _post, ...r } = await opPost(action.fields, "owner");
            return r;
          }
          case "finalize":
            return await opFinalize(action.jobId, "owner");
          case "refund":
            return await opRefund(action.jobId);
          case "quotes": {
            const { quotes: _q, ...r } = await opQuotes(action.jobId, "owner");
            return r;
          }
          case "pay": {
            const { bought: _b, ...r } = await opPay(action.jobId, action.manufacturer, "owner");
            return r;
          }
          case "release":
            return await opRelease(action.jobId, "owner");
          case "rate":
            return await opRate(action.jobId, action.manufacturer, action.manufacturerScore, action.designerScore, "owner");
          case "autopilotStart":
            return await opAutopilot(action.fields);
          case "autopilotStop": {
            const stopped = runner.stop();
            return stopped ? { ok: true, message: "Stopping after the current step." } : fail("IDLE", "The autopilot is not running.");
          }
        }
      } catch (e) {
        return fromError(e);
      }
    },

    log: (): LogEntry[] => log.map((e) => ({ ...e, refs: e.refs.map((r) => ({ ...r })) })),

    autopilot(): RunState | null {
      const run = runner.current();
      if (!run) return null;
      return { ...run, params: { ...run.params }, steps: run.steps.map((s) => ({ ...s, text: clean(s.text) })) };
    },

    autopilotDone: () => lastDone,

    async snapshot(): Promise<Snapshot> {
      try {
        const kit = deps.kit();
        const s = await kit.snapshot();
        return { ...s, home: clean(s.home), fault: s.fault === null ? null : clean(s.fault), clientAddress: kit.clientAddress, error: null };
      } catch (e) {
        return { error: clean(errMsg(e)) };
      }
    },

    enabled: () => controlsEnabled(deps.env),
    localCheck: (headers: HeaderBag) => checkLocal(headers),
  };
}

export type ControlService = ReturnType<typeof createControlService>;
