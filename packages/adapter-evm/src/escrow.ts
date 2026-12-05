// The escrowed print payment over PrintEscrow (contracts/src/PrintEscrow.sol). With PCBX_ESCROW_ADDRESS set in chain mode
// (fromEnv.ts) the print is no longer a plain transfer to the manufacturer:
//   pay     (client)        lock(jobId, payee, hashJson(req), deliverBy, review) with the quoted value; paymentRef = the lock tx
//   verify  (manufacturer)  the lock tx succeeded on the escrow and its Locked event names exactly this quote: payee, amount,
//                           quoteHash, jobId, and a delivery deadline still ahead. Only then does it mill.
//   deliver (manufacturer)  escrowBoard() wraps the board: markDone also calls markDelivered on the lock it was paid with
//   release (client)        EvmEscrow.release after PrintDone; or anyone once the review window passed with no dispute
// Money moves to the manufacturer only at release; nothing delivered by the deadline is refundable to the client.
import { hashJson, type Address, type Hex, type JobBoardPort, type PaymentRequirements, type PaymentsPort, type PaymentVerifierPort } from "@fabswarm/core";
import { BaseError, ContractFunctionRevertedError, decodeEventLog, encodeDeployData, type Account } from "viem";
import { makeClients, type ChainConfig, type Clients } from "./clients.ts";
import { ChainError, toRemoteError } from "./errors.ts";
import { printEscrowAbi, printEscrowBytecode } from "./escrowArtifact.ts";
import { hederaAccountToEvm } from "./payments.ts";
import { toRpcValue, unitsFor, type Units } from "./units.ts";

export { printEscrowAbi, printEscrowBytecode };
export const ESCROW_VARIABLE = "PCBX_ESCROW_ADDRESS";
export const DEFAULT_DELIVER_SECONDS = 3600; // the manufacturer has an hour to mark the board delivered
export const DEFAULT_REVIEW_SECONDS = 600; // then the client has 10 minutes to dispute before anyone may release

export function printEscrowDeployData(board: Address): Hex {
  return encodeDeployData({ abi: printEscrowAbi, bytecode: printEscrowBytecode, args: [board] });
}

export interface LockRecord {
  lockId: number;
  jobId: number;
  client: Address;
  payee: Address;
  amount: bigint; // contract units (tinybars on Hedera)
  quoteHash: Hex;
  deliverBy: number;
  reviewSeconds: number;
  state: "Locked" | "Delivered" | "Disputed" | "Released" | "Refunded";
}
const STATES = ["None", "Locked", "Delivered", "Disputed", "Released", "Refunded"] as const;

function revertName(e: unknown): string | null {
  if (!(e instanceof BaseError)) return null;
  const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
  return r?.data?.errorName ?? null;
}

// The Locked event in a lock transaction's receipt (only logs emitted by this escrow count).
async function lockedIn(c: Clients, escrow: Address, ref: Hex): Promise<{ status: "success" | "reverted"; blockNumber: bigint; to: Address | null; ev: LockRecord | null } | null> {
  const receipt = await c.public.getTransactionReceipt({ hash: ref }).catch((e: unknown) => {
    if (/NotFound/.test((e as { name?: string }).name ?? "")) return null;
    throw toRemoteError(e);
  });
  if (!receipt) return null;
  let ev: LockRecord | null = null;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== escrow) continue;
    try {
      const d = decodeEventLog({ abi: printEscrowAbi, data: log.data, topics: log.topics });
      if (d.eventName !== "Locked") continue;
      const a = d.args as { lockId: bigint; jobId: bigint; payee: Address; client: Address; amount: bigint; quoteHash: Hex; deliverBy: bigint; reviewSeconds: number };
      ev = {
        lockId: Number(a.lockId), jobId: Number(a.jobId), client: a.client.toLowerCase() as Address, payee: a.payee.toLowerCase() as Address,
        amount: a.amount, quoteHash: a.quoteHash.toLowerCase() as Hex, deliverBy: Number(a.deliverBy), reviewSeconds: Number(a.reviewSeconds), state: "Locked",
      };
    } catch {
      // another event of the escrow
    }
  }
  return { status: receipt.status, blockNumber: receipt.blockNumber, to: (receipt.to?.toLowerCase() as Address | undefined) ?? null, ev };
}

export interface EscrowConfig extends ChainConfig {
  escrow: Address;
  units?: Units;
  confirmations?: number;
  deliverSeconds?: number;
  reviewSeconds?: number;
  now?: () => number; // unix seconds
}

// Client and manufacturer actions on the escrow (lock, deliver, release, refund, dispute) plus reads.
export class EvmEscrow {
  readonly c: Clients;
  readonly cfg: EscrowConfig;
  readonly units: Units;
  constructor(cfg: EscrowConfig) {
    this.cfg = { ...cfg, escrow: cfg.escrow.toLowerCase() as Address };
    this.c = makeClients(cfg);
    this.units = unitsFor(cfg.chainId, cfg.units);
  }

  private async send(from: Address, functionName: "lock" | "markDelivered" | "release" | "refund" | "dispute", args: readonly unknown[], value?: bigint): Promise<Hex> {
    const account: Account | Address = this.c.signer(from);
    const call = { address: this.cfg.escrow, abi: printEscrowAbi, functionName, args, account, ...(value !== undefined ? { value } : {}) } as never;
    return this.c.serial(from, async () => {
      let hash: Hex;
      try {
        const { request } = await this.c.public.simulateContract(call);
        hash = await this.c.wallet.writeContract({ ...(request as object), account, chain: this.c.chain } as never);
      } catch (e) {
        const name = revertName(e);
        if (name) throw new ChainError(name, 409, { cause: e, message: `the escrow refused ${functionName}: ${name}` });
        throw toRemoteError(e);
      }
      const r = await this.c.public.waitForTransactionReceipt({ hash, confirmations: this.cfg.confirmations ?? 1 }).catch((e: unknown) => {
        throw new ChainError(toRemoteError(e).code, undefined, { cause: e, txHash: hash });
      });
      if (r.status !== "success") throw new ChainError("TX_FAILED", 409, { txHash: hash, message: `${functionName} reverted when mined` });
      return hash;
    });
  }

  async lock(req: PaymentRequirements, payer: Address): Promise<Hex> {
    const jobId = typeof req.extra.jobId === "number" ? req.extra.jobId : NaN;
    if (!Number.isSafeInteger(jobId) || jobId < 1) throw new ChainError("BAD_REQUIREMENTS", 400, { message: "a print quote names its jobId in extra" });
    const now = (this.cfg.now ?? (() => Math.floor(Date.now() / 1000)))();
    const deliverBy = BigInt(now + (this.cfg.deliverSeconds ?? DEFAULT_DELIVER_SECONDS));
    const value = toRpcValue(Number(req.amount), this.units);
    return this.send(payer, "lock", [BigInt(jobId), hederaAccountToEvm(req.payTo), hashJson(req), deliverBy, this.cfg.reviewSeconds ?? DEFAULT_REVIEW_SECONDS], value);
  }

  async lockOf(paymentRef: string): Promise<LockRecord | null> {
    if (!/^0x[0-9a-fA-F]{64}$/.test(paymentRef)) return null;
    const r = await lockedIn(this.c, this.cfg.escrow, paymentRef.toLowerCase() as Hex);
    return r?.status === "success" ? r.ev : null;
  }

  async getLock(lockId: number): Promise<LockRecord> {
    const l = (await this.c.public.readContract({ address: this.cfg.escrow, abi: printEscrowAbi, functionName: "getLock", args: [BigInt(lockId)] })) as {
      client: Address; deliverBy: bigint; reviewSeconds: number; payee: Address; deliveredAt: bigint; state: number; jobId: bigint; amount: bigint; quoteHash: Hex;
    };
    return {
      lockId, jobId: Number(l.jobId), client: l.client.toLowerCase() as Address, payee: l.payee.toLowerCase() as Address, amount: l.amount,
      quoteHash: l.quoteHash.toLowerCase() as Hex, deliverBy: Number(l.deliverBy), reviewSeconds: Number(l.reviewSeconds), state: STATES[l.state] as LockRecord["state"],
    };
  }

  markDelivered(lockId: number, photoHash: Hex, from: Address): Promise<Hex> {
    return this.send(from, "markDelivered", [BigInt(lockId), photoHash]);
  }
  release(lockId: number, from: Address): Promise<Hex> {
    return this.send(from, "release", [BigInt(lockId)]);
  }
  refund(lockId: number, from: Address): Promise<Hex> {
    return this.send(from, "refund", [BigInt(lockId)]);
  }
  dispute(lockId: number, reasonHash: Hex, from: Address): Promise<Hex> {
    return this.send(from, "dispute", [BigInt(lockId), reasonHash]);
  }
}

// A print quote (QuoteExtra: layoutHash, rateCardHash...) as opposed to a verifier fee ({ jobId, designer }).
export const isPrintQuote = (req: PaymentRequirements): boolean => typeof req.extra.layoutHash === "string" && typeof req.extra.rateCardHash === "string";

// The client's PaymentsPort: a print is a lock, not a transfer. With `fallback`, anything that is not a print quote (the
// designers' verifier fees, paid before the job is finalized) goes through it unchanged.
export class EscrowPayments implements PaymentsPort {
  readonly escrow: EvmEscrow;
  private readonly fallback: PaymentsPort | undefined;
  constructor(escrow: EvmEscrow, fallback?: PaymentsPort) {
    this.escrow = escrow;
    this.fallback = fallback;
  }
  async pay(req: PaymentRequirements, payer: Address, expect?: { payTo?: string }): Promise<{ paymentRef: string }> {
    if (this.fallback && !isPrintQuote(req)) return this.fallback.pay(req, payer, expect);
    return { paymentRef: await this.escrow.lock(req, payer) };
  }
}

export interface EscrowVerifierOptions {
  network?: string;
  minConfirmations?: number;
  minDeliverSeconds?: number; // the lock must leave the manufacturer at least this long to deliver (default 300)
  seen?: { get(ref: string): string | undefined | Promise<string | undefined>; set(ref: string, quoteHash: string): unknown };
  now?: () => number;
}

// The manufacturer's PaymentVerifierPort: the lock exists, on this escrow, for exactly this quote, with time left to deliver.
export class EscrowPaymentVerifier implements PaymentVerifierPort {
  private readonly e: EvmEscrow;
  private readonly o: EscrowVerifierOptions & { fallback?: PaymentVerifierPort };
  private readonly seen: NonNullable<EscrowVerifierOptions["seen"]>;
  // fallback: verifies what is not a print quote (the verifier service's fees) the old way
  constructor(escrow: EvmEscrow, o: EscrowVerifierOptions & { fallback?: PaymentVerifierPort } = {}) {
    this.e = escrow;
    this.o = o;
    this.seen = o.seen ?? new Map<string, string>();
  }
  async verify(paymentRef: string, req: PaymentRequirements): Promise<{ ok: boolean; reason?: string }> {
    if (this.o.fallback && !isPrintQuote(req)) return this.o.fallback.verify(paymentRef, req);
    if (!/^0x[0-9a-fA-F]{64}$/.test(paymentRef)) return { ok: false, reason: "NO_TX" };
    const ref = paymentRef.toLowerCase() as Hex;
    const quoteHash = hashJson(req);
    const prior = await this.seen.get(ref);
    if (prior !== undefined && prior !== quoteHash) return { ok: false, reason: "REUSED" };
    if (this.o.network !== undefined && req.network !== this.o.network) return { ok: false, reason: "NETWORK" };
    const [r, head] = await Promise.all([lockedIn(this.e.c, this.e.cfg.escrow, ref), this.e.c.public.getBlockNumber()]);
    if (!r) return { ok: false, reason: "NO_TX" };
    if (r.status !== "success") return { ok: false, reason: "TX_FAILED" };
    if (!r.ev) return { ok: false, reason: "NOT_A_LOCK" };
    let payTo: Address;
    try {
      payTo = hederaAccountToEvm(req.payTo);
    } catch {
      return { ok: false, reason: "PAY_TO" };
    }
    if (r.ev.payee !== payTo) return { ok: false, reason: "PAY_TO" };
    if (r.ev.amount !== BigInt(req.amount) * this.e.units.contractPerUnit) return { ok: false, reason: "AMOUNT" };
    if (r.ev.quoteHash !== quoteHash.toLowerCase()) return { ok: false, reason: "QUOTE_HASH" };
    if (typeof req.extra.jobId === "number" && r.ev.jobId !== req.extra.jobId) return { ok: false, reason: "JOB" };
    const now = (this.o.now ?? (() => Math.floor(Date.now() / 1000)))();
    if (r.ev.deliverBy < now + (this.o.minDeliverSeconds ?? 300)) return { ok: false, reason: "DEADLINE" };
    const live = await this.e.getLock(r.ev.lockId);
    if (live.state !== "Locked") return { ok: false, reason: `LOCK_${live.state.toUpperCase()}` }; // refunded or already used
    if (head - r.blockNumber + 1n < BigInt(this.o.minConfirmations ?? 1)) return { ok: false, reason: "CONFIRMATIONS" };
    await this.seen.set(ref, quoteHash);
    return { ok: true };
  }
}

// The manufacturer's board: markDone also marks the escrow lock it was paid with as delivered (the photo hash goes on
// both). A board marked done whose lock cannot be marked (deadline passed, refunded) throws, so the operator sees it.
export function escrowBoard(board: JobBoardPort, escrow: EvmEscrow): JobBoardPort {
  const paidWith = new Map<number, string>(); // jobId -> the paymentRef markPrinting recorded
  return new Proxy(board, {
    get(target, prop, receiver) {
      if (prop === "markPrinting") {
        return async (p: Parameters<JobBoardPort["markPrinting"]>[0]) => {
          const r = await target.markPrinting(p);
          paidWith.set(p.jobId, p.paymentRef);
          return r;
        };
      }
      if (prop === "markDone") {
        return async (p: Parameters<JobBoardPort["markDone"]>[0]) => {
          const r = await target.markDone(p);
          let ref = paidWith.get(p.jobId);
          if (!ref) {
            // after a restart: the paymentRef is on the board's PrintStarted event for this manufacturer
            const job = await target.getJob(p.jobId);
            ref = job.prints.find((x) => x.type === "PrintStarted" && x.manufacturer.toLowerCase() === p.manufacturer.toLowerCase())?.ref;
          }
          // A print paid another way (x402: a Hedera transaction id or a bearer payload, never a 0x hash) has no lock: PrintDone
          // stands and there is nothing to mark. A 0x chain transaction that is not a lock is a real error.
          if (ref && !/^0x[0-9a-fA-F]{64}$/.test(ref)) return r;
          const lock = ref ? await escrow.lockOf(ref) : null;
          if (!lock) throw new ChainError("NO_LOCK", 409, { message: `job ${p.jobId}: no escrow lock found for the print payment ${ref ?? "(none)"}` });
          if (lock.payee === p.manufacturer.toLowerCase()) await escrow.markDelivered(lock.lockId, p.photoHash, p.manufacturer);
          return r;
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}
