// The Kit the control service drives, made from the agent kit's CLIENT functions (createCtx, postJob, getQuotes,
// payAndPrint, jobStatus). This is the same code path an LLM agent uses through MCP, so its budget guard and its rule
// "never pay an unverified quote" apply unchanged. Server-side only.
import { budgetStatus, createCtx, getQuotes, jobStatus, lowerAddress, payAndPrint, postJob, type KitCtx } from "@pcbx/agent-kit";
import type { Hex, JobView } from "@pcbx/core";
import type { Kit, KitSnapshot } from "./service.ts";

const ROOT = "pcbx.eth";

export function kitFromCtx(ctx: KitCtx, rootName = ROOT): Kit {
  const caller = lowerAddress(ctx);
  return {
    clientAddress: caller,

    async snapshot(): Promise<KitSnapshot> {
      const library = (await ctx.ports.registry.getText(rootName, "eth.pcbx.library").catch(() => null)) as Hex | null;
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
  };
}

export { createCtx };
