// The three ports the application depends on (HLD §1.1). Phase 1 implements them locally
// (job board, ledger, registry in services/api); phase 2 swaps in Hedera, phase 3 swaps in ENS.
// Nothing above these interfaces changes between phases.
import type { Hex } from "./canonical.ts";
import type { PaymentRequirements } from "./payments.ts";

export type Address = `0x${string}`;

export type JobState = "Commit" | "Reveal" | "Scoring" | "Finalized" | "Refunded" | "Printing" | "Done";

export interface JobView {
  jobId: number;
  client: Address;
  bounty: number; // tinybars
  draftHash: Hex;
  rulesHash: Hex;
  commitDl: number; // unix seconds
  revealDl: number;
  scoreDl: number;
  state: JobState;
  commits: Address[];
  reveals: { designer: Address; layoutHash: Hex; order: number }[];
  scores: { designer: Address; pass: boolean; areaMm2: number; reportHash: Hex }[];
  winner: Address | null;
  prints: { type: "PrintStarted" | "PrintDone"; manufacturer: Address; ref: string }[];
}

export type BoardEventType =
  | "JobPosted"
  | "Committed"
  | "Revealed"
  | "Scored"
  | "Finalized"
  | "Refunded"
  | "PrintStarted"
  | "PrintDone"
  | "Payment"
  | "QuoteLog";

export interface BoardEvent {
  seq: number;
  type: BoardEventType;
  jobId: number;
  data: Record<string, unknown>;
  ts: number;
}

export interface TxRef {
  txRef: string;
}

export interface JobBoardPort {
  postJob(p: { client: Address; draftHash: Hex; rulesHash: Hex; bounty: number; commitDl: number; revealDl: number; scoreDl: number }): Promise<{ jobId: number } & TxRef>;
  commit(p: { jobId: number; designer: Address; commitment: Hex }): Promise<TxRef>;
  reveal(p: { jobId: number; designer: Address; layoutHash: Hex; salt: Hex }): Promise<TxRef>;
  postScore(p: { jobId: number; designer: Address; pass: boolean; areaMm2: number; reportHash: Hex; verifier: Address }): Promise<TxRef>;
  finalize(p: { jobId: number; caller: Address }): Promise<{ winner: Address | null } & TxRef>;
  refund(p: { jobId: number; caller: Address }): Promise<TxRef>;
  markPrinting(p: { jobId: number; manufacturer: Address; paymentRef: string }): Promise<TxRef>;
  markDone(p: { jobId: number; manufacturer: Address; photoHash: Hex }): Promise<TxRef>;
  getJob(jobId: number): Promise<JobView>;
  listJobs(): Promise<JobView[]>; // newest first
  events(sinceSeq: number): Promise<BoardEvent[]>; // every event with seq > sinceSeq, in order; adapters page internally
}

// The content-addressed file store: drafts, rules, layouts, reports and fab files, each under the keccak256 of its
// exact bytes. JSON objects must be stored as canonical bytes for their hash to equal hashJson(object).
export interface FilesPort {
  put(bytes: Uint8Array): Promise<Hex>;
  get(hash: Hex): Promise<Uint8Array>;
}

// Buyer side: pay a 402 requirement (a verified print quote, or a verifier fee).
// `expect.payTo` is the payee the CALLER verified against the registry; a port that signs (x402) pays only to it, never to
// what the 402 says. The two optional methods are for ports whose paymentRef is a bearer instrument (x402: the signed
// transaction itself): `signatureHeader` is what goes into PAYMENT-SIGNATURE, `display` is what may appear in logs.
export interface PaymentsPort {
  pay(req: PaymentRequirements, payer: Address, expect?: { payTo?: string }): Promise<{ paymentRef: string }>;
  signatureHeader?(paymentRef: string): string;
  display?(paymentRef: string): string;
}

// Seller side: is this payment reference a real payment for exactly these requirements?
export interface PaymentVerifierPort {
  verify(paymentRef: string, req: PaymentRequirements): Promise<{ ok: boolean; reason?: string }>;
}

// Names and records. Keys are the ENS keys (eth.fabswarm.*, agent-endpoint[web], ...); `block` is a version
// counter locally and the Sepolia block number in phase 3.
export interface RegistryPort {
  getText(name: string, key: string): Promise<string | null>;
  getAddress(name: string): Promise<Address | null>;
  textHistory(name: string, key: string): Promise<{ block: number; value: string }[]>;
  // The block of the latest change to this one record, not the chain head. A quote's rateCardBlock must equal it.
  currentBlock(name: string, key: string): Promise<number>;
}

// Reputation earned on the board (contracts/src/Ratings.sol): only a job's client rates, once per job and role, after the job is
// finalized; each rating is weighted by that job's bounty. The rated agent cannot write its own score.
export type RatingRole = "designer" | "manufacturer";
export interface RatingScore {
  count: number;
  sum: number; // sum of 1..5 scores
  weight: bigint; // sum of the rated jobs' bounties (contract units)
  weightedSum: bigint; // sum of score * bounty
}
export interface RatingsPort {
  scoreOf(subject: Address, role: RatingRole): Promise<RatingScore>;
  // Returns the transaction reference. Refused (ALREADY_RATED, NOT_CLIENT, NOT_FINALIZED, NOT_WINNER, BAD_SUBJECT) before anything is spent.
  rate(o: { from: Address; jobId: number; subject: Address; role: RatingRole; score: number; noteHash?: Hex }): Promise<string>;
}
