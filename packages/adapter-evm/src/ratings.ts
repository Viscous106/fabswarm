// RatingsPort over the Ratings contract (contracts/src/Ratings.sol), on any EVM chain the board lives on: Hedera through
// the JSON-RPC relay, anvil, or Tachi (pass makeClients a Tachi transport). The contract holds no value, so units do not
// matter here. Writes are simulated first: a refused rating (ALREADY_RATED, NOT_CLIENT, ...) costs nothing and surfaces as
// a ChainError with the contract's error name as its code.
import type { Address, Hex, RatingRole, RatingScore, RatingsPort } from "@fabswarm/core";
import { BaseError, ContractFunctionRevertedError, encodeDeployData, type Account } from "viem";
import type { Clients } from "./clients.ts";
import { ChainError, toRemoteError } from "./errors.ts";
import { ratingsAbi, ratingsBytecode } from "./ratingsArtifact.ts";

export { ratingsAbi, ratingsBytecode };
export const RATING_ROLE: Record<RatingRole, number> = { designer: 0, manufacturer: 1 };
export const RATINGS_VARIABLE = "PCBX_RATINGS_ADDRESS";

// The creation data for `new Ratings(board)`: what scripts/src/ratings.ts deploys.
export function ratingsDeployData(board: Address): Hex {
  return encodeDeployData({ abi: ratingsAbi, bytecode: ratingsBytecode, args: [board] });
}

function revertName(e: unknown): string | null {
  if (!(e instanceof BaseError)) return null;
  const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
  return r?.data?.errorName ?? null;
}

export class EvmRatings implements RatingsPort {
  private readonly o: { clients: Clients; address: Address; confirmations?: number };
  constructor(o: { clients: Clients; address: Address; confirmations?: number }) {
    this.o = o;
  }

  async scoreOf(subject: Address, role: RatingRole): Promise<RatingScore> {
    const s = (await this.o.clients.public.readContract({ address: this.o.address, abi: ratingsAbi, functionName: "scoreOf", args: [subject, RATING_ROLE[role]] })) as {
      count: bigint; sum: bigint; weight: bigint; weightedSum: bigint;
    };
    return { count: Number(s.count), sum: Number(s.sum), weight: s.weight, weightedSum: s.weightedSum };
  }

  async ratedSubject(jobId: number, role: RatingRole): Promise<Address | null> {
    const a = (await this.o.clients.public.readContract({ address: this.o.address, abi: ratingsAbi, functionName: "ratedSubject", args: [BigInt(jobId), RATING_ROLE[role]] })) as Address;
    return /^0x0{40}$/i.test(a) ? null : (a.toLowerCase() as Address);
  }

  async rate(r: { from: Address; jobId: number; subject: Address; role: RatingRole; score: number; noteHash?: Hex }): Promise<string> {
    if (!Number.isInteger(r.score) || r.score < 1 || r.score > 5) throw new ChainError("BAD_SCORE", 400, { message: "a score is an integer from 1 to 5" });
    const c = this.o.clients;
    const account: Account | Address = c.signer(r.from);
    const call = {
      address: this.o.address, abi: ratingsAbi, functionName: "rate",
      args: [BigInt(r.jobId), r.subject, RATING_ROLE[r.role], r.score, r.noteHash ?? `0x${"0".repeat(64)}`], account,
    } as const;
    return c.serial(r.from, async () => {
      let hash: Hex;
      try {
        const { request } = await c.public.simulateContract(call as never);
        hash = await c.wallet.writeContract({ ...(request as object), account, chain: c.chain } as never);
      } catch (e) {
        const name = revertName(e);
        if (name) throw new ChainError(name, 409, { cause: e, message: `the Ratings contract refused: ${name}` });
        throw toRemoteError(e);
      }
      const receipt = await c.public.waitForTransactionReceipt({ hash, confirmations: this.o.confirmations ?? 1 });
      if (receipt.status !== "success") throw new ChainError("REVERTED", undefined, { txHash: hash, message: `rating ${hash} reverted when mined` });
      return hash;
    });
  }
}
