// The Kit the control service drives, made from the agent kit's CLIENT functions (createCtx, postJob, getQuotes,
// payAndPrint, jobStatus). This is the same code path an LLM agent uses through MCP, so its budget guard and its rule
// "never pay an unverified quote" apply unchanged. Server-side only.
import { budgetStatus, createCtx, getQuotes, jobStatus, lowerAddress, payAndPrint, postJob, rateJob, releasePrint, type KitCtx } from "@fabswarm/agent-kit";
import type { Hex, JobView } from "@fabswarm/core";
import type { Kit, KitSnapshot } from "./service.ts";

const ROOT = "fabswarm.eth";

export function kitFromCtx(ctx: KitCtx, rootName = ROOT): Kit {
  const caller = lowerAddress(ctx);
  return {
    clientAddress: caller,

    async snapshot(): Promise<KitSnapshot> {
      const library = (await ctx.ports.registry.getText(rootName, "eth.fabswarm.library").catch(() => null)) as Hex | null;
      const fault = ctx.budget.fault;
      if (fault) return { policy: ctx.budget.policy, spentToday: 0, remainingToday: 0, unresolved: [], home: ctx.budget.home, fault: fault.message, library };
      const s = budgetStatus(ctx);
      return { policy: s.policy, spentToday: s.spentToday, remainingToday: s.remainingToday, unresolved: s.unresolved, home: ctx.budget.home, fault: null, library };
    },

    async postJob(draft, bountyTinybar, windowMinutes) {
      const r = await postJob(ctx, draft, bountyTinybar, { commitMin: windowMinutes, revealMin: windowMinutes, scoreMin: windowMinutes });
      return { jobId: r.jobId, txRef: r.txRef, commitDl: r.commitDl, revealDl: r.revealDl, scoreDl: r.scoreDl };
    },

    async getJob(jobId): Promise<JobView> {
      const { submissions: _s, ...job } = await jobStatus(ctx, jobId);
      return job;
    },

    async finalize(jobId) {
      const r = await ctx.ports.board.finalize({ jobId, caller });
      if (!r.winner) throw new Error("the board finalized the job without naming a winner");
      return { winner: r.winner, txRef: r.txRef };
    },

    async refund(jobId) {
      return { txRef: (await ctx.ports.board.refund({ jobId, caller })).txRef };
    },

    getQuotes: (jobId) => getQuotes(ctx, jobId),
    payAndPrint: (jobId, manufacturer) => payAndPrint(ctx, jobId, manufacturer),
    async releasePrint(jobId) {
      const r = await releasePrint(ctx, { jobId });
      return { lockId: r.lockId, amount: r.amount, payee: r.payee, tx: r.tx };
    },
    async rateJob(jobId, manufacturer, manufacturerScore, designerScore) {
      const r = await rateJob(ctx, { jobId, manufacturer, manufacturerScore, designerScore });
      const lines: string[] = [];
      const refs: { label: string; value: string }[] = [];
      for (const x of [r.manufacturer, r.designer]) {
        lines.push(x.tx ? `${x.role} ${x.score}/5` : `${x.role}: ${x.refused} (${x.message ?? ""})`);
        if (x.tx) refs.push({ label: `${x.role} rating tx`, value: x.tx });
      }
      return { lines, refs };
    },
  };
}

// A chain configuration that is missing the start block: say where it must be set. The control panel builds its own chain
// ports from the website's environment, so the API having the variable is not enough. Names the variable, never a value.
const START_BLOCK = "PCBX_CHAIN_START_BLOCK";
export function explainBuildError(e: unknown): unknown {
  if (!(e instanceof Error)) return e;
  const named = (e as { variable?: unknown }).variable === START_BLOCK || e.message.includes(START_BLOCK);
  if (!named || /website/i.test(e.message)) return e;
  const hint = `The control panel signs on the same chain as the API, so the website's own environment needs ${START_BLOCK} too (make demo-external passes it; docs/HEDERA-RUNBOOK.md says where the number comes from).`;
  return Object.assign(new Error(`${e.message}. ${hint}`), { cause: e });
}

// A Kit whose real context is built on first use: in chain mode the ports need the node, which may not be up when the
// website starts. The client address is known at once (it comes from the key). A failed build is not remembered, so the
// next click tries again.
export function deferredKit(clientAddress: string, build: () => Promise<Kit>): Kit {
  let built: Promise<Kit> | null = null;
  const real = (): Promise<Kit> => {
    built ??= build().catch((e: unknown) => {
      built = null;
      throw explainBuildError(e);
    });
    return built;
  };
  return {
    clientAddress,
    snapshot: async () => (await real()).snapshot(),
    postJob: async (draft, bounty, minutes) => (await real()).postJob(draft, bounty, minutes),
    getJob: async (jobId) => (await real()).getJob(jobId),
    finalize: async (jobId) => (await real()).finalize(jobId),
    refund: async (jobId) => (await real()).refund(jobId),
    getQuotes: async (jobId) => (await real()).getQuotes(jobId),
    payAndPrint: async (jobId, manufacturer) => (await real()).payAndPrint(jobId, manufacturer),
    releasePrint: async (jobId) => {
      const k = await real();
      if (!k.releasePrint) throw Object.assign(new Error("no print escrow configured"), { code: "NO_ESCROW" });
      return k.releasePrint(jobId);
    },
    rateJob: async (jobId, m, ms, ds) => {
      const k = await real();
      if (!k.rateJob) throw Object.assign(new Error("no Ratings contract configured"), { code: "NO_RATINGS" });
      return k.rateJob(jobId, m, ms, ds);
    },
  };
}

export { createCtx };
