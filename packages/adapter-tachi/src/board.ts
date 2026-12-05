// JobBoardPort on Tachi: the existing EvmJobBoard over tachiTransport, plus the one call that differs.
//
// Everything the agents do on the board (commit, reveal, postScore, finalize, refund, markPrinting, markDone, getJob,
// listJobs, events) has the same signature and the same events on JobBoardToken as on the Hedera JobBoard, so it goes
// to an EvmJobBoard unchanged. Only posting differs, because the bounty is a token, not native value: the client
// approves the board (once, for the maximum, when its allowance is too low) and calls postJob(..., bounty), which pulls
// the bounty into escrow.
import { EvmJobBoard, NATIVE_UNITS, toRemoteError, ChainError, type EventSource } from "@fabswarm/adapter-evm";
import type { Address, BoardEvent, Hex, JobBoardPort, JobView, TxRef } from "@fabswarm/core";
import { createPublicClient, createWalletClient, defineChain, maxUint256, parseEventLogs, type Chain, type PublicClient, type Transport, type WalletClient } from "viem";
import { fabTokenAbi, tokenBoardAbi } from "./artifacts.ts";
import { TACHI_CHAIN_ID } from "./transport.ts";

export function tachiChain(rpcUrl: string, explorer?: string): Chain {
  return defineChain({
    id: TACHI_CHAIN_ID,
    name: "Tachi (Bitcoin Signet)",
    nativeCurrency: { name: "Signet bitcoin", symbol: "sBTC", decimals: 8 },
    rpcUrls: { default: { http: [rpcUrl] } },
    ...(explorer ? { blockExplorers: { default: { name: "tachibtcscan", url: explorer } } } : {}),
  });
}

export interface TachiBoardConfig {
  transport: Transport; // tachiTransport({ rpc, sender }) holding the keys of the actors this process acts for
  rpcUrl: string; // for display and the chain definition only; every request goes through `transport`
  board: Address; // JobBoardToken
  token: Address; // the bounty token (FabToken)
  actors: Address[]; // addresses whose keys the transport's sender holds
  fromBlock: bigint; // the board's deployment height: where event scans start
  events?: EventSource;
}

export class TachiJobBoard implements JobBoardPort {
  private readonly inner: EvmJobBoard;
  private readonly cfg: TachiBoardConfig;
  private readonly chain: Chain;
  private readonly pub: PublicClient;
  private readonly wallet: WalletClient;

  constructor(cfg: TachiBoardConfig) {
    this.cfg = cfg;
    this.chain = tachiChain(cfg.rpcUrl);
    this.pub = createPublicClient({ chain: this.chain, transport: cfg.transport, cacheTime: 0 }) as PublicClient;
    this.wallet = createWalletClient({ chain: this.chain, transport: cfg.transport });
    // 1 port unit = 1 token base unit (FabToken has 8 decimals, the same scale as the market's prices).
    this.inner = new EvmJobBoard({
      rpcUrl: cfg.rpcUrl,
      chainId: TACHI_CHAIN_ID,
      transport: cfg.transport,
      accounts: cfg.actors,
      contractAddress: cfg.board,
      units: NATIVE_UNITS,
      fromBlock: cfg.fromBlock,
      pollingInterval: 1_000,
      ...(cfg.events ? { events: cfg.events } : {}),
    });
  }

  async postJob(p: { client: Address; draftHash: Hex; rulesHash: Hex; bounty: number; commitDl: number; revealDl: number; scoreDl: number }): Promise<{ jobId: number } & TxRef> {
    if (!Number.isSafeInteger(p.bounty) || p.bounty <= 0) throw new ChainError("BAD_AMOUNT", 400, { message: "the bounty must be a positive whole number of token units" });
    const bounty = BigInt(p.bounty);
    const client = p.client.toLowerCase() as Address;
    try {
      const allowance = (await this.pub.readContract({ address: this.cfg.token, abi: fabTokenAbi, functionName: "allowance", args: [client, this.cfg.board] })) as bigint;
      if (allowance < bounty) {
        const { request } = await this.pub.simulateContract({ address: this.cfg.token, abi: fabTokenAbi, functionName: "approve", args: [this.cfg.board, maxUint256], account: client });
        await this.pub.waitForTransactionReceipt({ hash: await this.wallet.writeContract({ ...request, account: client, chain: this.chain } as never) });
      }
      const { request } = await this.pub.simulateContract({
        address: this.cfg.board,
        abi: tokenBoardAbi,
        functionName: "postJob",
        args: [p.draftHash, p.rulesHash, BigInt(p.commitDl), BigInt(p.revealDl), BigInt(p.scoreDl), bounty],
        account: client,
      });
      const hash = await this.wallet.writeContract({ ...request, account: client, chain: this.chain } as never);
      const receipt = await this.pub.waitForTransactionReceipt({ hash });
      const [posted] = parseEventLogs({ abi: tokenBoardAbi, eventName: "JobPosted", logs: receipt.logs });
      if (!posted) throw new ChainError("BAD_RECEIPT", 502, { txHash: hash, message: "no JobPosted log" });
      return { jobId: Number(posted.args.jobId), txRef: hash };
    } catch (e) {
      throw e instanceof ChainError ? e : toRemoteError(e);
    }
  }

  commit(p: { jobId: number; designer: Address; commitment: Hex }): Promise<TxRef> {
    return this.inner.commit(p);
  }
  reveal(p: { jobId: number; designer: Address; layoutHash: Hex; salt: Hex }): Promise<TxRef> {
    return this.inner.reveal(p);
  }
  postScore(p: { jobId: number; designer: Address; pass: boolean; areaMm2: number; reportHash: Hex; verifier: Address }): Promise<TxRef> {
    return this.inner.postScore(p);
  }
  finalize(p: { jobId: number; caller: Address }): Promise<{ winner: Address | null } & TxRef> {
    return this.inner.finalize(p);
  }
  refund(p: { jobId: number; caller: Address }): Promise<TxRef> {
    return this.inner.refund(p);
  }
  markPrinting(p: { jobId: number; manufacturer: Address; paymentRef: string }): Promise<TxRef> {
    return this.inner.markPrinting(p);
  }
  markDone(p: { jobId: number; manufacturer: Address; photoHash: Hex }): Promise<TxRef> {
    return this.inner.markDone(p);
  }
  getJob(jobId: number): Promise<JobView> {
    return this.inner.getJob(jobId);
  }
  listJobs(): Promise<JobView[]> {
    return this.inner.listJobs();
  }
  events(sinceSeq: number): Promise<BoardEvent[]> {
    return this.inner.events(sinceSeq);
  }
}
