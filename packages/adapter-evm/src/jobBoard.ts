// JobBoardPort over the JobBoard contract on any EVM JSON-RPC endpoint (local anvil; Hedera via Hashio).
// Writes: simulate (eth_call, so a rule violation comes back as the contract's named error), send as the
// actor named in the call, wait for the receipt. Reads: the contract's stored job plus its events from an
// EventSource (eth_getLogs by default; the mirror node on Hedera).
//
// Differences from LocalJobBoard that come from being a chain (asserted in test/boardConformance.ts):
//   - txRef is the transaction hash, not "E-<seq>";
//   - the sender pays gas, so the client's balance drops by bounty + fee;
//   - no "Payment" events: bounty and payout move as native value;
//   - event cursors are block-based (see events.ts), not 1, 2, 3...;
//   - "now" for the job state is the latest block's timestamp; a transaction runs in a later block, so its
//     time is at least one block after the one you read.
import type { Address, BoardEvent, Hex, JobBoardPort, JobState, JobView, TxRef } from "@fabswarm/core";
import { parseEventLogs, type Account, type TransactionReceipt } from "viem";
import { jobBoardAbi } from "./abi.ts";
import { makeClients, type ChainConfig, type Clients } from "./clients.ts";
import { ChainError, toRemoteError } from "./errors.ts";
import { JsonRpcEventSource, toBoardEvent, type EventSource } from "./events.ts";
import { fromContractValue, toRpcValue, unitsFor, type Units } from "./units.ts";

export interface EvmBoardConfig extends ChainConfig {
  contractAddress: Address;
  units?: Units; // default by chain id (units.ts)
  fromBlock?: bigint; // deployment block: where event scans start
  events?: EventSource; // default: eth_getLogs on rpcUrl
  confirmations?: number; // receipts to wait for (default 1)
  now?: () => number | Promise<number>; // unix seconds for the job state; default: latest block timestamp
}

type Fn = "postJob" | "commit" | "reveal" | "postScore" | "finalize" | "refund" | "markPrinting" | "markDone";

const SETTLED = { open: 0, finalized: 1, refunded: 2 } as const;
const lower = (a: string) => a.toLowerCase() as Address;

export class EvmJobBoard implements JobBoardPort {
  private readonly cfg: EvmBoardConfig;
  private readonly c: Clients;
  private readonly units: Units;
  private readonly source: EventSource;

  constructor(cfg: EvmBoardConfig) {
    this.cfg = cfg;
    this.c = makeClients(cfg);
    this.units = unitsFor(cfg.chainId, cfg.units);
    this.source = cfg.events ?? new JsonRpcEventSource({ client: this.c.public, address: cfg.contractAddress, ...(cfg.fromBlock !== undefined ? { fromBlock: cfg.fromBlock } : {}) });
  }

  async postJob(p: { client: Address; draftHash: Hex; rulesHash: Hex; bounty: number; commitDl: number; revealDl: number; scoreDl: number }) {
    const value = toRpcValue(p.bounty, this.units);
    const r = await this.send(p.client, "postJob", [p.draftHash, p.rulesHash, BigInt(p.commitDl), BigInt(p.revealDl), BigInt(p.scoreDl)], value);
    const [posted] = parseEventLogs({ abi: jobBoardAbi, eventName: "JobPosted", logs: r.receipt.logs });
    if (!posted) throw new ChainError("BAD_RECEIPT", 502, { txHash: r.receipt.transactionHash, message: "no JobPosted log" });
    return { jobId: Number(posted.args.jobId), txRef: r.txRef };
  }

  async commit(p: { jobId: number; designer: Address; commitment: Hex }): Promise<TxRef> {
    return { txRef: (await this.send(p.designer, "commit", [BigInt(p.jobId), p.commitment])).txRef };
  }

  async reveal(p: { jobId: number; designer: Address; layoutHash: Hex; salt: Hex }): Promise<TxRef> {
    return { txRef: (await this.send(p.designer, "reveal", [BigInt(p.jobId), p.layoutHash, p.salt])).txRef };
  }

  async postScore(p: { jobId: number; designer: Address; pass: boolean; areaMm2: number; reportHash: Hex; verifier: Address }): Promise<TxRef> {
    return { txRef: (await this.send(p.verifier, "postScore", [BigInt(p.jobId), p.designer, p.pass, p.areaMm2, p.reportHash])).txRef };
  }

  async finalize(p: { jobId: number; caller: Address }) {
    const r = await this.send(p.caller, "finalize", [BigInt(p.jobId)]);
    const [fin] = parseEventLogs({ abi: jobBoardAbi, eventName: "Finalized", logs: r.receipt.logs });
    if (!fin) throw new ChainError("BAD_RECEIPT", 502, { txHash: r.receipt.transactionHash, message: "no Finalized log" });
    return { winner: lower(fin.args.winner), txRef: r.txRef };
  }

  async refund(p: { jobId: number; caller: Address }): Promise<TxRef> {
    return { txRef: (await this.send(p.caller, "refund", [BigInt(p.jobId)])).txRef };
  }

  // Open to anyone, as on LocalJobBoard: readers trust only events from a listed manufacturer.
  async markPrinting(p: { jobId: number; manufacturer: Address; paymentRef: string }): Promise<TxRef> {
    return { txRef: (await this.send(p.manufacturer, "markPrinting", [BigInt(p.jobId), p.paymentRef])).txRef };
  }

  async markDone(p: { jobId: number; manufacturer: Address; photoHash: Hex }): Promise<TxRef> {
    return { txRef: (await this.send(p.manufacturer, "markDone", [BigInt(p.jobId), p.photoHash])).txRef };
  }

  async getJob(jobId: number): Promise<JobView> {
    const [stored, events, now] = await Promise.all([this.stored(jobId), this.decoded({ since: 0, jobId }), this.now()]);
    return this.view(jobId, stored, events, now);
  }

  async listJobs(): Promise<JobView[]> {
    const count = Number(await this.read(() => this.c.public.readContract({ address: this.cfg.contractAddress, abi: jobBoardAbi, functionName: "jobCount" })));
    const ids = Array.from({ length: count }, (_, i) => count - i); // newest first
    const [stored, events, now] = await Promise.all([Promise.all(ids.map((id) => this.stored(id))), this.decoded({ since: 0 }), this.now()]);
    return ids.map((id, i) => this.view(id, stored[i]!, events.filter((e) => e.jobId === id), now));
  }

  // The same views from events the caller already holds (the API's indexer keeps every board event in its database), so no log is
  // scanned: only the contract's stored job(s) and the latest block's time are read. getJob/listJobs rescan the log from the deployment
  // block on every call, which on a live chain takes tens of seconds. `events` may hold other jobs' and non-board events; they are ignored.
  async getJobFrom(jobId: number, events: readonly BoardEvent[]): Promise<JobView> {
    const [stored, now] = await Promise.all([this.stored(jobId), this.now()]);
    return this.view(jobId, stored, events.filter((e) => e.jobId === jobId), now);
  }

  async listJobsFrom(events: readonly BoardEvent[]): Promise<JobView[]> {
    const count = Number(await this.read(() => this.c.public.readContract({ address: this.cfg.contractAddress, abi: jobBoardAbi, functionName: "jobCount" })));
    const ids = Array.from({ length: count }, (_, i) => count - i); // newest first
    const [stored, now] = await Promise.all([Promise.all(ids.map((id) => this.stored(id))), this.now()]);
    return ids.map((id, i) => this.view(id, stored[i]!, events.filter((e) => e.jobId === id), now));
  }

  async events(sinceSeq: number): Promise<BoardEvent[]> {
    return this.decoded({ since: sinceSeq });
  }

  // ---- internals ----

  private async decoded(q: { since: number; jobId?: number }): Promise<BoardEvent[]> {
    const logs = await this.source.logs(q);
    const out: BoardEvent[] = [];
    for (const l of logs) {
      const e = toBoardEvent(l, this.units);
      if (e && (q.jobId === undefined || e.jobId === q.jobId)) out.push(e);
    }
    return out;
  }

  private async now(): Promise<number> {
    if (this.cfg.now) return this.cfg.now();
    return this.read(async () => Number((await this.c.public.getBlock({ blockTag: "latest" })).timestamp));
  }

  private stored(jobId: number) {
    return this.read(() => this.c.public.readContract({ address: this.cfg.contractAddress, abi: jobBoardAbi, functionName: "getJob", args: [BigInt(jobId)] }));
  }

  private async read<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (e) {
      throw toRemoteError(e);
    }
  }

  private view(jobId: number, j: Awaited<ReturnType<EvmJobBoard["stored"]>>, events: BoardEvent[], now: number): JobView {
    const of = <T extends BoardEvent["type"]>(t: T) => events.filter((e) => e.type === t).map((e) => e.data);
    const prints = events
      .filter((e) => e.type === "PrintStarted" || e.type === "PrintDone")
      .map((e) => ({
        type: e.type as "PrintStarted" | "PrintDone",
        manufacturer: e.data.manufacturer as Address,
        ref: String(e.type === "PrintStarted" ? e.data.paymentRef : e.data.photoHash),
      }));
    const settled = Number(j.settled);
    let state: JobState;
    if (settled === SETTLED.refunded) state = "Refunded";
    else if (settled === SETTLED.finalized) state = prints.some((p) => p.type === "PrintDone") ? "Done" : prints.some((p) => p.type === "PrintStarted") ? "Printing" : "Finalized";
    else if (now < Number(j.commitDl)) state = "Commit";
    else if (now < Number(j.revealDl)) state = "Reveal";
    else state = "Scoring";
    return {
      jobId,
      client: lower(j.client),
      bounty: fromContractValue(j.bounty, this.units),
      draftHash: j.draftHash,
      rulesHash: j.rulesHash,
      commitDl: Number(j.commitDl),
      revealDl: Number(j.revealDl),
      scoreDl: Number(j.scoreDl),
      state,
      commits: of("Committed").map((d) => d.designer as Address),
      reveals: of("Revealed").map((d) => ({ designer: d.designer as Address, layoutHash: d.layoutHash as Hex, order: Number(d.order) })),
      scores: of("Scored").map((d) => ({ designer: d.designer as Address, pass: Boolean(d.pass), areaMm2: Number(d.areaMm2), reportHash: d.reportHash as Hex })),
      winner: settled === SETTLED.finalized ? lower(j.best) : null,
      prints,
    };
  }

  // Simulate first (a rule violation surfaces as the contract's named error and nothing is sent), then send as
  // `actor` and wait for the receipt. A transaction that still reverts when mined (the chain moved between the
  // simulation and the block) throws with its hash and, when a fresh simulation can name it, the rule's code.
  private async send(actor: Address, functionName: Fn, args: readonly unknown[], value?: bigint): Promise<{ txRef: Hex; receipt: TransactionReceipt }> {
    const account: Account | Address = this.c.signer(actor);
    // viem cannot type a call whose function name is a union; the ABI still checks names and the tests the args.
    const call = { address: this.cfg.contractAddress, abi: jobBoardAbi, functionName, args, account, ...(value !== undefined ? { value } : {}) } as never;
    // One transaction of this actor at a time (nonces): see oneAtATime in clients.ts.
    const { hash, receipt } = await this.c.serial(actor, async () => {
      let hash: Hex;
      try {
        const { request } = await this.c.public.simulateContract(call);
        hash = await this.c.wallet.writeContract({ ...(request as object), account, chain: this.c.chain } as never);
      } catch (e) {
        throw toRemoteError(e);
      }
      try {
        return { hash, receipt: await this.c.public.waitForTransactionReceipt({ hash, confirmations: this.cfg.confirmations ?? 1 }) };
      } catch (e) {
        const err = toRemoteError(e);
        throw new ChainError(err.code, err.status, { cause: e, txHash: hash });
      }
    });
    if (receipt.status !== "success") {
      // Name the rule that failed by simulating again on the state that beat us (e.g. SETTLED when another
      // caller's finalize landed first). If the call would now succeed, all we can say is REVERTED.
      const code = await this.c.public.simulateContract(call).then(
        () => "REVERTED",
        (e: unknown) => toRemoteError(e).code,
      );
      throw new ChainError(code, undefined, { txHash: hash, message: `transaction ${hash} reverted when mined` });
    }
    return { txRef: hash, receipt };
  }
}
