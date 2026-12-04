// Contract reverts and node errors become RemoteError with the same codes (and HTTP-like statuses) the phase-1
// HTTP adapter raises, so callers switch on one set of codes whichever board they talk to.
import { RemoteError } from "@pcbx/core";
import { BaseError, ContractFunctionRevertedError, decodeErrorResult, InsufficientFundsError, type Hex } from "viem";
import { jobBoardAbi } from "./abi.ts";

// LocalJobBoard's BoardCode list (services/api/src/jobBoard.ts).
export const BOARD_CODES = [
  "NO_JOB",
  "BAD_DEADLINES",
  "COMMIT_CLOSED",
  "ALREADY_COMMITTED",
  "REVEAL_WINDOW",
  "COMMIT_MISMATCH",
  "ALREADY_REVEALED",
  "NOT_VERIFIER",
  "NOT_REVEALED",
  "ALREADY_SCORED",
  "SCORE_CLOSED",
  "TOO_EARLY",
  "NO_PASS",
  "HAS_PASS",
  "SETTLED",
  "NOT_FINALIZED",
] as const;

// Every custom error the contract declares: the board codes, the ledger's BAD_AMOUNT, and contract-only ones.
export const CONTRACT_ERRORS = [...BOARD_CODES, "BAD_AMOUNT", "NOT_OWNER", "NOTHING_OWED", "REENTRANT", "PAY_FAILED"] as const;

// The status the API would answer with: NO_JOB 404, a bad request 400, a rule violation 409.
export function statusOf(code: string): number {
  if (code === "NO_JOB") return 404;
  if (code === "BAD_AMOUNT" || code === "NO_SIGNER" || code === "BAD_UNITS_CONFIG" || code === "BAD_PAY_TO") return 400;
  if (code === "RPC_ERROR" || code === "MIRROR_ERROR" || code === "BAD_UNITS") return 502;
  return 409;
}

// A RemoteError that also carries the transaction (when there was one) and the underlying error.
export class ChainError extends RemoteError {
  readonly txHash: Hex | undefined;
  constructor(code: string, status = statusOf(code), opts: { cause?: unknown; txHash?: Hex; message?: string } = {}) {
    super(code, status);
    if (opts.message) this.message = `${code}: ${opts.message}`;
    if (opts.cause !== undefined) Object.defineProperty(this, "cause", { value: opts.cause, enumerable: false, configurable: true, writable: true });
    this.txHash = opts.txHash;
  }
}

const KNOWN = new Set<string>(CONTRACT_ERRORS);

function revertData(e: unknown): Hex | undefined {
  const d = (e as { data?: unknown }).data;
  if (typeof d === "string" && /^0x[0-9a-fA-F]*$/.test(d)) return d as Hex;
  if (d && typeof d === "object" && typeof (d as { data?: unknown }).data === "string") return (d as { data: Hex }).data;
  return undefined;
}

export function toRemoteError(e: unknown): RemoteError {
  if (e instanceof RemoteError) return e;
  let name: string | undefined;
  let insufficient = false;
  const visit = (x: unknown) => {
    if (x instanceof ContractFunctionRevertedError) {
      if (x.data?.errorName) name ??= x.data.errorName;
      else if (x.raw) name ??= decode(x.raw);
    }
    if (x instanceof InsufficientFundsError) insufficient = true;
    if (!name && x && typeof x === "object" && "data" in x) {
      const raw = revertData(x);
      if (raw && raw.length >= 10) name = decode(raw);
    }
  };
  if (e instanceof BaseError) e.walk((x) => (visit(x), false));
  else visit(e);
  if (name) return new ChainError(KNOWN.has(name) ? name : "REVERTED", undefined, { cause: e });
  const text = e instanceof Error ? `${e.message} ${e instanceof BaseError ? e.details : ""}` : String(e);
  if (insufficient || /insufficient funds/i.test(text)) return new ChainError("INSUFFICIENT_FUNDS", undefined, { cause: e });
  if (/execution reverted|reverted/i.test(text)) return new ChainError("REVERTED", undefined, { cause: e });
  return new ChainError("RPC_ERROR", undefined, { cause: e });
}

function decode(data: Hex): string {
  try {
    return decodeErrorResult({ abi: jobBoardAbi, data }).errorName;
  } catch {
    return "REVERTED";
  }
}
