// Designer tools (HLD 6.3, 11.6): find work, read it hash-checked, commit a layout, reveal it, pay the verifier.
//
// Commit-reveal: commitment = commitment(jobId, address, hashBytes(layout), salt) with a random 32-byte salt. The salt
// (and a copy of the committed layout) is written to the kit's state BEFORE the commit is sent, so a crash between
// commit and reveal loses nothing, and revealLayout needs only the job id.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  commitment, hashBytes, hashJson, PaymentRequirements, Draft, Report, Rules,
  type Hex, type JobView, type PaymentRequirements as Requirements,
} from "@fabswarm/core";
import { instanceKey, jobFingerprint } from "./budget.ts";
import { assetOf, lowerAddress, networkOf, type KitCtx } from "./ctx.ts";
import { askForQuote, purchase, type Quoted } from "./paid.ts";
import { withKeyLock } from "./mutex.ts";
import { endpointOf, K, txLinkOf, VERIFIER_NAME } from "./client.ts";
import { readLayout, saveLayout } from "./state.ts";

const text = new TextDecoder();

function parseJson(bytes: Uint8Array, what: string): unknown {
  try {
    return JSON.parse(text.decode(bytes));
  } catch {
    throw new Error(`${what} is not valid JSON`);
  }
}

export async function listOpenJobs(ctx: KitCtx): Promise<JobView[]> {
  return (await ctx.ports.board.listJobs()).filter((j) => j.state === "Commit");
}

async function fetchChecked(ctx: KitCtx, hash: Hex, what: string): Promise<Uint8Array> {
  const bytes = await ctx.ports.files.get(hash);
  if (hashBytes(bytes) !== hash.toLowerCase()) throw new Error(`hash mismatch: the ${what} file served for ${hash} does not hash to it. Do not design against it.`);
  return bytes;
}

export async function getJob(ctx: KitCtx, jobId: number): Promise<{ job: JobView; draft: Draft; rules: Rules }> {
  const job = await ctx.ports.board.getJob(jobId);
  const [draftBytes, rulesBytes] = [await fetchChecked(ctx, job.draftHash, "draft"), await fetchChecked(ctx, job.rulesHash, "rules")];
  const draft = Draft.safeParse(parseJson(draftBytes, "the draft"));
  const rules = Rules.safeParse(parseJson(rulesBytes, "the rules"));
  if (!draft.success) throw new Error(`job ${jobId}'s draft is not a valid draft: ${draft.error.issues[0]?.message}`);
  if (!rules.success) throw new Error(`job ${jobId}'s rules are not valid rules: ${rules.error.issues[0]?.message}`);
  return { job, draft: draft.data, rules: rules.data };
}

export async function commitLayout(ctx: KitCtx, jobId: number, layoutPath: string): Promise<{ jobId: number; txRef: string; layoutHash: Hex; commitment: Hex; txLink?: string }> {
  ctx.budget.assertUsable(); // no readable state means no salt could be kept: do not commit
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(layoutPath));
  } catch (e) {
    throw new Error(`cannot read the layout file ${layoutPath}: ${(e as Error).message}`);
  }
  if (bytes.length === 0) throw new Error(`the layout file ${layoutPath} is empty`);
  const layoutHash = hashBytes(bytes);

  const me = lowerAddress(ctx);
  // One commit at a time per (home, job): two parallel calls must not both pass the "already committed" check, or the
  // second would overwrite the salt of a commit that landed and the layout could never be revealed.
  return withKeyLock(`${ctx.budget.home}\u0000${jobId}`, async () => {
    const job = await ctx.ports.board.getJob(jobId);
    if (job.state !== "Commit") throw new Error(`job ${jobId} is not in the commit phase (state ${job.state}, commit deadline ${job.commitDl})`);
    // Already on the board: the stored salt and layout belong to that commitment and must not be replaced.
    if (job.commits.some((c) => c.toLowerCase() === me)) throw new Error(`already committed to job ${jobId}; reveal it with reveal_layout after the commit deadline (${job.commitDl})`);

    const salt = `0x${randomBytes(32).toString("hex")}` as Hex;
    const state = ctx.budget.state;
    // Keyed by the job INSTANCE, so another database's job with this number keeps its own salt and layout.
    const inst = instanceKey(jobId, jobFingerprint(job));
    saveLayout(ctx.budget.home, layoutHash, bytes);
    state.salts[inst] = salt;
    state.layouts[inst] = layoutHash;
    ctx.budget.save(); // BEFORE the commit goes out

    const c = commitment(jobId, me, layoutHash, salt);
    const { txRef } = await ctx.ports.board.commit({ jobId, designer: me, commitment: c });
    return { jobId, txRef, layoutHash, commitment: c, ...txLinkOf(ctx, txRef) };
  });
}

export async function revealLayout(ctx: KitCtx, jobId: number): Promise<{ jobId: number; txRef: string; layoutHash: Hex; txLink?: string }> {
  ctx.budget.assertUsable();
  const { salts, layouts } = ctx.budget.state;
  const inst = instanceKey(jobId, jobFingerprint(await ctx.ports.board.getJob(jobId)));
  // A record written by an older kit is keyed by the bare job number: still tried, because the board itself rejects a
  // salt or layout that does not match the commitment (no money is at stake here).
  const salt = salts[inst] ?? salts[String(jobId)];
  const layoutHash = layouts[inst] ?? layouts[String(jobId)];
  if (!salt || !layoutHash) throw new Error(`no commitment stored for job ${jobId}: commit_layout first (the salt is kept in the kit's state)`);
  const bytes = readLayout(ctx.budget.home, layoutHash);
  if (hashBytes(bytes) !== layoutHash) throw new Error(`hash mismatch: the stored layout copy for job ${jobId} no longer hashes to the committed ${layoutHash}`);

  const stored = await ctx.ports.files.put(bytes);
  if (stored !== layoutHash) throw new Error("hash mismatch: the API stored the layout under a different hash than keccak256 of its bytes");
  const { txRef } = await ctx.ports.board.reveal({ jobId, designer: lowerAddress(ctx), layoutHash, salt });
  return { jobId, txRef, layoutHash, ...txLinkOf(ctx, txRef) };
}

export async function requestVerification(ctx: KitCtx, jobId: number): Promise<{ reportHash: Hex; report: Report }> {
  const me = lowerAddress(ctx);
  const endpoint = await endpointOf(ctx, VERIFIER_NAME);
  const url = `${endpoint}/verify`;
  const body = { jobId, designer: me };

  // The fee is verified like a print quote: shape, network and asset, bound to this job and designer, the amount equal
  // to the registry's published price and the payee equal to the registry's account for the verifier.
  const quote = async (): Promise<Quoted> => {
    const raw = await askForQuote(ctx, VERIFIER_NAME, url, body);
    const [price, payee] = [await ctx.ports.registry.getText(VERIFIER_NAME, "eth.fabswarm.verifier.price"), await ctx.ports.registry.getText(VERIFIER_NAME, K.payee)];
    const req = PaymentRequirements.safeParse(raw);
    const problems: string[] = [];
    if (!req.success) problems.push("malformed requirement");
    else {
      const r = req.data;
      const [network, asset] = [networkOf(ctx), assetOf(ctx)];
      if (r.network !== network || r.asset !== asset) problems.push(`network/asset ${r.network}/${r.asset} is not ${network}/${asset}`);
      if (r.extra.jobId !== jobId || typeof r.extra.designer !== "string" || r.extra.designer.toLowerCase() !== me) problems.push("bound to another job or designer");
      if (!price || r.amount !== price) problems.push(`amount ${r.amount} != registry price ${price ?? "(none)"}`);
      if (!payee || r.payTo.toLowerCase() !== payee.toLowerCase()) problems.push(`payTo ${r.payTo} != registry account ${payee ?? "(none)"}`);
    }
    return { req: raw as Requirements, problems, ...(payee ? { payee } : {}) };
  };

  const paid = await purchase(ctx, { who: VERIFIER_NAME, url, body, jobId, fp: jobFingerprint(await ctx.ports.board.getJob(jobId)), kind: "verify", quote });
  const answer = paid.body as { reportHash?: unknown; report?: unknown };
  const report = Report.safeParse(answer.report);
  if (!report.success || typeof answer.reportHash !== "string" || hashJson(report.data) !== answer.reportHash.toLowerCase()) {
    throw new Error(`hash mismatch: the verifier's report does not hash to its reportHash (payment ${paid.paymentRef} was made). Ask the human.`);
  }
  if (report.data.jobId !== jobId || report.data.designer.toLowerCase() !== me) throw new Error(`the verifier's report is for another job or designer (payment ${paid.paymentRef} was made). Ask the human.`);
  return { reportHash: answer.reportHash.toLowerCase() as Hex, report: report.data };
}
