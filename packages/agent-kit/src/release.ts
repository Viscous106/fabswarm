// release_print: the last step of a locked print (contracts/src/PrintEscrow.sol, chain mode with PCBX_ESCROW_ADDRESS). The
// client's pay_and_print locked the quoted amount for the manufacturer; the manufacturer's PrintDone marked the lock delivered;
// now the job's client releases it, and only then does the money move. The lock is found from the board's PrintStarted
// reference (the lock transaction) and its state is read now from the contract, never assumed.
//
// Without a release the manufacturer is still paid: anyone may release once the review window has passed with no dispute.
import { lowerAddress, type KitCtx } from "./ctx.ts";

export type EscrowLockState = "Locked" | "Delivered" | "Disputed" | "Released" | "Refunded";
// The part of adapter-evm's EvmEscrow the kit uses (kept structural so the kit does not depend on a chain library).
export interface EscrowPort {
  lockOf(paymentRef: string): Promise<{ lockId: number; payee: string } | null>;
  getLock(lockId: number): Promise<{ lockId: number; payee: string; amount: bigint; state: EscrowLockState }>;
  release(lockId: number, from: `0x${string}`): Promise<string>;
}

export interface PrintRelease {
  jobId: number;
  lockId: number;
  payee: string;
  amount: number; // the escrow's units (tinybars on Hedera)
  tx: string;
  txLink?: string;
}

export class ReleaseRefused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "ReleaseRefused";
  }
}

export async function releasePrint(ctx: KitCtx, a: { jobId: number }): Promise<PrintRelease> {
  const escrow = ctx.escrow;
  if (!escrow) throw new ReleaseRefused("NO_ESCROW", "the print escrow is not configured (chain mode with PCBX_ESCROW_ADDRESS): prints were paid directly, nothing to release");
  const job = await ctx.ports.board.getJob(a.jobId);
  const me = lowerAddress(ctx);
  if (job.client.toLowerCase() !== me) throw new ReleaseRefused("NOT_CLIENT", `only job ${a.jobId}'s client (${job.client}) releases its print; this agent is ${me}`);
  const done = job.prints.find((p) => p.type === "PrintDone");
  if (!done) throw new ReleaseRefused("NOT_DONE", `job ${a.jobId} has no PrintDone yet: wait for print_status to say done (an undelivered lock goes back to you after its deadline)`);
  const started = job.prints.find((p) => p.type === "PrintStarted" && p.manufacturer.toLowerCase() === done.manufacturer.toLowerCase());
  const lock = started ? await escrow.lockOf(started.ref) : null;
  if (!lock) throw new ReleaseRefused("NO_LOCK", `job ${a.jobId}'s print payment ${started?.ref ?? "(none)"} is not an escrow lock: nothing to release`);
  const now = await escrow.getLock(lock.lockId);
  if (now.state !== "Delivered") {
    throw new ReleaseRefused(
      now.state === "Released" ? "ALREADY_RELEASED" : "NOT_DELIVERED",
      `lock ${lock.lockId} is ${now.state}${now.state === "Released" ? ": the manufacturer was already paid" : ", not Delivered: not released"}`,
    );
  }
  const tx = await escrow.release(lock.lockId, me);
  return { jobId: a.jobId, lockId: lock.lockId, payee: now.payee, amount: Number(now.amount), tx, ...(ctx.links ? { txLink: ctx.links.tx(tx) } : {}) };
}
