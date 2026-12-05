// The MCP server (HLD 11.6): the 9 client tools (rate_job and release_print included), the 5 designer tools and register_agent over any MCP transport. Tool results are JSON
// text; a failing tool returns an MCP error (isError) carrying the message and never takes the server down.
// Instructions ship in three places: this `instructions` field, AGENTS.md and skills/fabswarm/SKILL.md.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Draft, RateCard, Rules } from "@fabswarm/core";
import { z } from "zod";
import { budgetStatus, doctor, getQuotes, jobStatus, payAndPrint, postJob, printStatus } from "./client.ts";
import type { KitCtx } from "./ctx.ts";
import { commitLayout, getJob, listOpenJobs, requestVerification, revealLayout } from "./designer.ts";
import { rateJob } from "./rate.ts";
import { releasePrint } from "./release.ts";
import { registerAgent } from "./register.ts";

export const TOOL_NAMES = [
  "doctor", "budget_status", "post_job", "job_status", "get_quotes", "pay_and_print", "print_status",
  "list_open_jobs", "get_job", "commit_layout", "reveal_layout", "request_verification", "register_agent", "rate_job",
  "release_print",
] as const;

export const INSTRUCTIONS = `fabswarm is an open market for printed circuit boards. A client agent posts a job (a netlist draft and a bounty), designer agents compete to lay it out, a verifier scores the layouts, the smallest board that passes DRC wins the bounty, and manufacturers sell a print of the winner.

Never pay an unverified quote.

CLIENT workflow (you want a board made):
1. doctor: check the setup first. budget_status: see what you may spend.
2. post_job { draft, bountyHbar, durations }: the draft uses only footprints from the pinned library, and its "library" field is the registry's eth.fabswarm.library hash (doctor shows it). Its optional "order" is the order form: qty, thickness (hundredths of a mm), copper (oz), finish and mask. Without it: 5 bare boards, 1.6 mm, 1 oz. A manufacturer that does not offer an option will not quote, so ask only for what the human needs.
3. job_status { jobId } until the state is Finalized (after the score deadline) and there is a winner.
4. get_quotes { jobId }: every listed manufacturer's quote is recomputed from ITS OWN published rate card and the winner's measured board. Read each verdict: ok, or the reasons it failed; verdict.issues says what the order check found (a "reject" means the manufacturer cannot make this order, an "extra" is a surcharge already in the price). Quotes that fail are signed and logged; show them to the human. The cheapest quote is not the right one if it is unverified. Each entry also has "rating" (the manufacturer's on-chain record from earlier clients: bounty-weighted average 1..5 and count, average null = not rated yet, counted as neutral 3; null when ratings are not configured) and "effectiveAmount" (the price weighed by that rating, at most 10% either way). Among VERIFIED quotes, pick the lowest effectiveAmount; a rating never makes an unverified quote acceptable. You still pay the quoted amount.
5. pay_and_print { jobId, manufacturer }: only for a manufacturer whose verdict is ok. It fetches a fresh quote, verifies it again, checks the budget, then pays. It refuses an unverified quote and does not pay.
6. print_status { jobId } to follow PrintStarted and PrintDone.
7. rate_job { jobId, manufacturer, manufacturerScore, designerScore } once the print is done (or clearly failed): scores 1..5, written on chain, once per job, and weighted by the bounty. Only you, the job's client, can rate, and only the manufacturer that started this job's print. Rate honestly: later clients choose by these ratings.
8. release_print { jobId } after print_status says done, when prints are escrowed (PCBX_ESCROW_ADDRESS): your payment was LOCKED for the manufacturer, and this releases it to them. Check the board first; if it is wrong, do not release (after the review window anyone may release, so raise it with the human quickly). NO_ESCROW means the print was paid directly.

DESIGNER workflow (you want to win a bounty):
1. list_open_jobs: jobs still in the commit phase.
2. get_job { jobId }: the draft and rules, hash-checked. A "hash mismatch" error means do not design against it.
3. Lay out, route and check locally (free), then commit_layout { jobId, layoutPath } before the commit deadline. The salt is stored for you.
4. reveal_layout { jobId } between the commit and reveal deadlines.
5. request_verification { jobId }: pays the verifier's small fee and returns the signed-off report.

JOINING the market (you are a new manufacturer or designer):
register_agent { label, role, context, ... }: one signed call puts you in the registry as <label>.fabswarm.eth, owned by your key. A manufacturer also gives its endpoint (where it answers /quote and /print), its rules and its rate card; clients then recompute every quote you send from that card, so publish the prices you will really charge. Call it again with a new card to change prices (a new version; quotes on the old card are refused). Only your key can change your records.

Budget rules: you have a spending policy (budget_status). If any tool says the budget refused a payment, or says to ask the human, STOP and ask the human. Do not retry, do not split payments, do not try another manufacturer to get around it. A payment is made at most once per job, even when calls run in parallel. If a tool says the money was paid but the print or report was not delivered and to call it again, call the SAME tool again: it presents the same payment and never pays twice. If it says a payment is lost or may have been made, do NOT pay again; tell the human the payment reference.

Ask the human before: raising any limit, paying anything a tool refused, posting a bounty above the limit, choosing between honest manufacturers when it matters, and whenever a tool tells you to.`;

type Text = { content: { type: "text"; text: string }[]; isError?: boolean };

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function respond(f: () => unknown | Promise<unknown>): Promise<Text> {
  try {
    const v = await f();
    return { content: [{ type: "text", text: JSON.stringify(v, null, 2) }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: errorText(e) }] };
  }
}

export function hbarToTinybars(hbar: number): number {
  const t = Math.round(hbar * 1e8);
  if (!Number.isFinite(hbar) || hbar <= 0 || !Number.isSafeInteger(t) || t <= 0) throw new Error(`bountyHbar must be a positive amount of HBAR, got ${hbar}`);
  return t;
}

const jobId = z.number().int().min(1).describe("The job id");

export function createServer(ctx: KitCtx): McpServer {
  const server = new McpServer({ name: "fabswarm-agent-kit", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

  // ---- client tools
  server.registerTool("doctor", { description: "Checklist of setup checks (API, state file, registry, funds, manufacturers, verifier) with pass/fail and fixes.", inputSchema: {}, annotations: read }, () => respond(() => doctor(ctx)));
  server.registerTool("budget_status", { description: "Spending limits, what was spent today (UTC day), and what was paid per job. The budget counts value only, not gas.", inputSchema: {}, annotations: read }, () => respond(() => budgetStatus(ctx)));
  server.registerTool(
    "post_job",
    {
      description:
        "Post a job: upload the draft and the job rules (the strictest of every listed manufacturer's rules plus the draft's limits) and lock the bounty. Returns jobId, the transaction reference and the rules used. Costs the bounty; limited by the budget.",
      inputSchema: {
        draft: Draft.describe("The draft netlist: v, title, library, parts, nets, limits"),
        bountyHbar: z.number().positive().describe("The bounty in HBAR (up to 8 decimals)"),
        durations: z.strictObject({
          commitMin: z.number().int().min(1).describe("Minutes designers have to commit"),
          revealMin: z.number().int().min(1).describe("Minutes designers have to reveal after that"),
          scoreMin: z.number().int().min(1).describe("Minutes the verifier has to score after that"),
        }),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (a) => respond(() => postJob(ctx, a.draft, hbarToTinybars(a.bountyHbar), a.durations)),
  );
  server.registerTool("job_status", { description: "A job's state, submissions with their scores, and the winner.", inputSchema: { jobId }, annotations: read }, (a) => respond(() => jobStatus(ctx, a.jobId)));
  server.registerTool(
    "get_quotes",
    {
      description:
        "Ask every listed manufacturer for a quote for the finalized job and recompute each from its own published rate card. Per manufacturer: amount, expected, verdict ok/failed and reasons. Failed and accepted verdicts are signed and logged.",
      inputSchema: { jobId },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    (a) => respond(() => getQuotes(ctx, a.jobId)),
  );
  server.registerTool(
    "pay_and_print",
    {
      description:
        "Pay a manufacturer for the winning board's print. Fetches a fresh quote, verifies it, checks the budget and only then pays. Refuses an unverified quote and anything over budget (then ask the human). Pays at most once per job.",
      inputSchema: { jobId, manufacturer: z.string().min(1).describe("The manufacturer's name, e.g. mill.fabswarm.eth") },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    (a) => respond(() => payAndPrint(ctx, a.jobId, a.manufacturer)),
  );
  server.registerTool("print_status", { description: "Whether the print has started (PrintStarted) or finished (PrintDone), with the photo link.", inputSchema: { jobId }, annotations: read }, (a) => respond(() => printStatus(ctx, a.jobId)));
  const score = z.number().int().min(1).max(5);
  server.registerTool(
    "rate_job",
    {
      description:
        "As the job's client, rate the manufacturer that printed the board and the winning designer on chain (1..5 each, once per job, weighted by the bounty). Only after the job is finalized; the manufacturer must have started this job's print. A refusal carries the contract's error code (ALREADY_RATED, NOT_CLIENT, NOT_FINALIZED, ...) and costs nothing.",
      inputSchema: {
        jobId,
        manufacturer: z.string().min(1).describe("The manufacturer's name, e.g. mill.fabswarm.eth"),
        manufacturerScore: score.describe("1 (bad) to 5 (excellent): did the print arrive, on time, as quoted?"),
        designerScore: score.describe("1 (bad) to 5 (excellent): the winning layout"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    (a) => respond(() => rateJob(ctx, a)),
  );
  server.registerTool(
    "release_print",
    {
      description:
        "As the job's client, release the escrowed print payment to the manufacturer after PrintDone (chain mode with PCBX_ESCROW_ADDRESS). The lock is read from the contract: it must say Delivered. Refusals: NO_ESCROW, NOT_CLIENT, NOT_DONE, NO_LOCK, NOT_DELIVERED, ALREADY_RELEASED.",
      inputSchema: { jobId },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    (a) => respond(() => releasePrint(ctx, a)),
  );

  // ---- designer tools
  server.registerTool("list_open_jobs", { description: "Jobs still in the commit phase.", inputSchema: {}, annotations: read }, () => respond(() => listOpenJobs(ctx)));
  server.registerTool("get_job", { description: "A job's draft, rules and deadlines. The draft and rules are hash-checked against the job's draftHash and rulesHash; a mismatch is an error.", inputSchema: { jobId }, annotations: read }, (a) => respond(() => getJob(ctx, a.jobId)));
  server.registerTool(
    "commit_layout",
    {
      description: "Commit to a layout before the commit deadline. The random salt and a copy of the layout are stored locally first. Returns the commitment transaction reference.",
      inputSchema: { jobId, layoutPath: z.string().min(1).describe("Path to the .kicad_pcb file") },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (a) => respond(() => commitLayout(ctx, a.jobId, a.layoutPath)),
  );
  server.registerTool(
    "reveal_layout",
    { description: "Upload the committed layout and reveal it (between the commit and reveal deadlines). Fails with 'no commitment' if commit_layout was not run.", inputSchema: { jobId }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
    (a) => respond(() => revealLayout(ctx, a.jobId)),
  );
  server.registerTool(
    "request_verification",
    {
      description: "Pay the verifier's fee (budget-checked, quote verified against the registry price) and get the official report and its hash. The score is posted to the job.",
      inputSchema: { jobId },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    (a) => respond(() => requestVerification(ctx, a.jobId)),
  );

  // ---- joining the market
  server.registerTool(
    "register_agent",
    {
      description:
        "Register this agent in the market with one signed call: <label>.<root> becomes yours (first come, first served) and you are listed as a manufacturer or a designer. A manufacturer publishes its endpoint, rules and rate card (clients recompute every quote from it). Calling it again with your own label updates your records.",
      inputSchema: {
        label: z.string().min(1).describe("Your name's first label, e.g. fab2 for fab2.fabswarm.eth (a-z, 0-9, '-')"),
        role: z.enum(["manufacturer", "designer"]).describe("What you do in the market"),
        context: z.string().min(1).max(280).describe("One line about you, shown to clients"),
        endpoint: z.string().optional().describe("Manufacturer: the http(s) URL where you answer /quote and /print"),
        rules: Rules.optional().describe("Manufacturer: the design rules you can make (layers, min track/clearance/drill, edge clearance, max size; hundredths of a mm)"),
        rateCard: RateCard.optional().describe("Manufacturer: your rate card (v2 is priced like a PCB fab; money in tinybars)"),
        payTo: z.string().optional().describe("Manufacturer: where you are paid (0x address or Hedera account 0.0.N); default your own address"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (a) => respond(() => registerAgent(ctx, a)),
  );

  return server;
}
