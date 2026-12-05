// rate_job: the job's client rates the manufacturer that printed the board and the winning designer, on chain (contracts/src/
// Ratings.sol through ctx.ratings). The contract enforces who may rate (only the job's client, after finalize, once per job and
// role, the designer must be the winner) and weighs each rating by the job's bounty. The kit adds one rule the contract cannot
// see: a manufacturer is rated only if the board shows a PrintStarted for this job FROM the address its registry name points at,
// so an honest client never names a manufacturer that did not take the job.
//
// Each role is tried on its own: a refusal of one (ALREADY_RATED, NO_PRINT, ...) is reported with its code and the other is
// still sent. Only when nothing was rated does the call fail, with every code in the message.
import type { Address, RatingRole } from "@fabswarm/core";
import { lowerAddress, type KitCtx } from "./ctx.ts";

export interface RoleRating {
  role: RatingRole;
  subject: Address | null;
  score: number;
  tx?: string;
  txLink?: string;
  refused?: string; // the error code: a contract error (NOT_CLIENT, NOT_FINALIZED, NOT_WINNER, ALREADY_RATED, BAD_SUBJECT, BAD_SCORE) or the kit's (NO_PRINT, NO_ADDRESS)
  message?: string;
}

export interface JobRating {
  jobId: number;
  manufacturer: RoleRating & { name: string };
  designer: RoleRating;
}

export class RatingRefused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "RatingRefused";
  }
}

const RATABLE = ["Finalized", "Printing", "Done"];

function checkScore(name: string, s: number): void {
  if (!Number.isInteger(s) || s < 1 || s > 5) throw new RatingRefused("BAD_SCORE", `${name} must be an integer from 1 to 5, got ${s}`);
}

export async function rateJob(ctx: KitCtx, a: { jobId: number; manufacturer: string; manufacturerScore: number; designerScore: number }): Promise<JobRating> {
  const ratings = ctx.ratings;
  if (!ratings) throw new RatingRefused("NO_RATINGS", "ratings are not configured: set PCBX_RATINGS_ADDRESS (chain mode), or use a Tachi deployment that has a Ratings contract");
  checkScore("manufacturerScore", a.manufacturerScore);
  checkScore("designerScore", a.designerScore);
  const job = await ctx.ports.board.getJob(a.jobId);
  if (job.client.toLowerCase() !== lowerAddress(ctx)) throw new RatingRefused("NOT_CLIENT", `only job ${a.jobId}'s client (${job.client}) may rate it; this agent is ${lowerAddress(ctx)}`);
  if (!RATABLE.includes(job.state) || !job.winner) throw new RatingRefused("NOT_FINALIZED", `job ${a.jobId} is ${job.state}: rate it after it is finalized with a winner (Finalized, Printing or Done)`);
  const from = lowerAddress(ctx);

  const send = async (r: RoleRating): Promise<RoleRating> => {
    if (r.refused || !r.subject) return r;
    try {
      const tx = await ratings.rate({ from, jobId: a.jobId, subject: r.subject, role: r.role, score: r.score });
      return { ...r, tx, ...(ctx.links ? { txLink: ctx.links.tx(tx) } : {}) };
    } catch (e) {
      const code = typeof (e as { code?: unknown }).code === "string" ? (e as { code: string }).code : "FAILED";
      return { ...r, refused: code, message: e instanceof Error ? e.message : String(e) };
    }
  };

  const subject = (await ctx.ports.registry.getAddress(a.manufacturer))?.toLowerCase() as Address | undefined;
  let m: RoleRating = { role: "manufacturer", subject: subject ?? null, score: a.manufacturerScore };
  if (!subject) m = { ...m, refused: "NO_ADDRESS", message: `${a.manufacturer} has no address in the registry` };
  else if (!job.prints.some((p) => p.type === "PrintStarted" && p.manufacturer.toLowerCase() === subject)) {
    m = { ...m, refused: "NO_PRINT", message: `the board has no PrintStarted for job ${a.jobId} from ${a.manufacturer} (${subject}): only the manufacturer that took the job can be rated for it` };
  }
  const manufacturer = { ...(await send(m)), name: a.manufacturer };
  const designer = await send({ role: "designer", subject: job.winner.toLowerCase() as Address, score: a.designerScore });

  if (!manufacturer.tx && !designer.tx) throw new RatingRefused(manufacturer.refused ?? designer.refused ?? "FAILED", `nothing was rated: manufacturer ${manufacturer.refused} (${manufacturer.message}); designer ${designer.refused} (${designer.message})`);
  return { jobId: a.jobId, manufacturer, designer };
}
