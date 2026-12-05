// The on-chain trust panel for a job page: what the Ratings contract says about each quoted manufacturer, and the state
// of every PrintEscrow lock for this job. Read on the server through PCBX_CHAIN_RPC_URL (never shown on a page), straight
// from the contracts, so nothing here is self-reported by an agent or by our API.
//
// Locks are found by reading lockCount and walking back through getLock (newest first, at most `maxScan`): the escrow has
// no per-job index, and a log query over a wide block range is refused by Hedera's relay. Amounts come back in contract
// units and are converted to port units (tinybars) with the services' own units rule.
import { checkUnitsForChain, fromContractValue, printEscrowAbi, RATING_ROLE, ratingsAbi, unitsByName } from "@fabswarm/adapter-evm";
import { effectivePrice, ratingAverage, type RatingScore } from "@fabswarm/core";
import { createPublicClient, http, pad, toEventSelector, toHex, type PublicClient } from "viem";
import type { ChainInfo } from "./api.ts";

export interface ManufacturerRating {
  address: string;
  count: number;
  average: number | null; // bounty-weighted, 1..5; null when nobody rated it yet (the market treats that as 3)
  // how the client weighs its quotes: +/-10% of the price at the extremes (core effectivePrice), as a factor
  priceFactor: number;
}
export type LockState = "Locked" | "Delivered" | "Disputed" | "Released" | "Refunded";
export interface EscrowLock {
  lockId: number;
  payee: string;
  client: string;
  amount: number; // port units (tinybars)
  state: LockState;
  deliverBy: number; // unix seconds
  deliveredAt: number | null;
  reviewSeconds: number;
  releasableAt: number | null; // once delivered: when anyone may release if the client has not disputed
  lockTx?: string | null; // the lock transaction: the board's PrintStarted reference for this payee (set by the loader)
  deliveredTx?: string | null; // the markDelivered transaction (Hedera: from the mirror node's contract logs)
  settledTx?: string | null; // the release or refund transaction
}

// Hedera's JSON-RPC relay refuses wide log queries, but the mirror node filters a contract's logs by topic within a time
// window (at most 7 days). Each lock bounds its own window: delivered at deliveredAt, settled after it (or after the deadline).
const MIRRORS: Record<number, string> = { 295: "https://mainnet.mirrornode.hedera.com", 296: "https://testnet.mirrornode.hedera.com", 297: "https://previewnet.mirrornode.hedera.com" };
const TOPIC = {
  Delivered: toEventSelector("Delivered(uint256,bytes32)"),
  Released: toEventSelector("Released(uint256,address,uint256,address)"),
  Refunded: toEventSelector("Refunded(uint256,address,uint256,address)"),
};
const WEEK = 7 * 86400;
type Fetch = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
async function firstLogTx(f: Fetch, mirror: string, escrow: string, topic0: string, lockId: number, from: number, to: number): Promise<string | null> {
  const lo = Math.max(0, Math.floor(from));
  const hi = Math.min(Math.floor(to), lo + WEEK - 1);
  const url = `${mirror}/api/v1/contracts/${escrow}/results/logs?topic0=${topic0}&topic1=${pad(toHex(lockId), { size: 32 })}&timestamp=gte:${lo}&timestamp=lte:${hi}&order=asc&limit=1`;
  const r = await f(url);
  if (!r.ok) return null;
  const body = (await r.json()) as { logs?: { transaction_hash?: string }[] };
  const tx = body.logs?.[0]?.transaction_hash;
  return typeof tx === "string" && /^0x[0-9a-fA-F]{64}$/.test(tx) ? tx.toLowerCase() : null;
}
export async function lockEvents(o: { fetch: Fetch; mirror: string; escrow: string; now: number }, l: EscrowLock): Promise<Pick<EscrowLock, "deliveredTx" | "settledTx">> {
  const out: Pick<EscrowLock, "deliveredTx" | "settledTx"> = { deliveredTx: null, settledTx: null };
  try {
    if (l.deliveredAt !== null) out.deliveredTx = await firstLogTx(o.fetch, o.mirror, o.escrow, TOPIC.Delivered, l.lockId, l.deliveredAt - 120, l.deliveredAt + 120);
    if (l.state === "Released" || l.state === "Refunded") {
      const start = (l.deliveredAt ?? l.deliverBy - WEEK) - 120;
      out.settledTx = await firstLogTx(o.fetch, o.mirror, o.escrow, TOPIC[l.state], l.lockId, start, o.now);
    }
  } catch {
    // the links are extra: a mirror-node failure leaves them out, the lock state from the contract still shows
  }
  return out;
}
export interface JobTrust {
  ratingsAddress: string | null;
  escrowAddress: string | null;
  ratings: ManufacturerRating[];
  locks: EscrowLock[];
  scanned: number; // how many of the newest locks were read
  totalLocks: number;
}
export type ChainTrust = (jobId: number, manufacturers: string[], chain: ChainInfo) => Promise<JobTrust>;

export class ChainTrustError extends Error {}

const STATES = ["None", "Locked", "Delivered", "Disputed", "Released", "Refunded"] as const;
const isAddress = (a: string) => /^0x[0-9a-f]{40}$/.test(a);

type Reader = Pick<PublicClient, "readContract">;

export function chainTrustFrom(o: {
  client: Reader; ratings?: string | null; escrow?: string | null; envUnits?: string | undefined; maxScan?: number;
  mirror?: string | null; // Hedera mirror node for the lock's event links; default by chain id (none on anvil)
  fetch?: Fetch; now?: () => number;
}): ChainTrust {
  const ratingsAddress = o.ratings?.trim().toLowerCase() || null;
  const escrowAddress = o.escrow?.trim().toLowerCase() || null;
  if (ratingsAddress && !isAddress(ratingsAddress)) throw new ChainTrustError("PCBX_RATINGS_ADDRESS is not an address");
  if (escrowAddress && !isAddress(escrowAddress)) throw new ChainTrustError("PCBX_ESCROW_ADDRESS is not an address");
  const maxScan = o.maxScan ?? 40;

  return async (jobId, manufacturers, chain) => {
    const name = chain.units ?? o.envUnits;
    const named = name ? unitsByName(name) : undefined;
    if (name && !named) throw new ChainTrustError(`unknown chain units "${name}"`);
    let units;
    try {
      units = checkUnitsForChain(chain.chainId, named);
    } catch (e) {
      throw new ChainTrustError((e as Error).message);
    }

    const subjects = [...new Set(manufacturers.map((a) => a.toLowerCase()))].filter(isAddress);
    const ratings: ManufacturerRating[] = ratingsAddress
      ? await Promise.all(
          subjects.map(async (address) => {
            const s = (await o.client.readContract({
              address: ratingsAddress as `0x${string}`, abi: ratingsAbi, functionName: "scoreOf", args: [address as `0x${string}`, RATING_ROLE.manufacturer],
            })) as { count: bigint; sum: bigint; weight: bigint; weightedSum: bigint };
            const score: RatingScore = { count: Number(s.count), sum: Number(s.sum), weight: s.weight, weightedSum: s.weightedSum };
            return { address, count: score.count, average: ratingAverage(score), priceFactor: effectivePrice(1, score) };
          }),
        )
      : [];

    let locks: EscrowLock[] = [];
    let totalLocks = 0;
    let scanned = 0;
    if (escrowAddress) {
      const esc = escrowAddress as `0x${string}`;
      totalLocks = Number((await o.client.readContract({ address: esc, abi: printEscrowAbi, functionName: "lockCount" })) as bigint);
      const ids: number[] = [];
      for (let id = totalLocks; id >= 1 && ids.length < maxScan; id--) ids.push(id);
      scanned = ids.length;
      const all = await Promise.all(
        ids.map(async (lockId) => {
          const l = (await o.client.readContract({ address: esc, abi: printEscrowAbi, functionName: "getLock", args: [BigInt(lockId)] })) as {
            client: string; deliverBy: bigint; reviewSeconds: number; payee: string; deliveredAt: bigint; state: number; jobId: bigint; amount: bigint;
          };
          return { lockId, l };
        }),
      );
      locks = all
        .filter(({ l }) => Number(l.jobId) === jobId)
        .map(({ lockId, l }) => {
          const deliveredAt = l.deliveredAt > 0n ? Number(l.deliveredAt) : null;
          return {
            lockId,
            payee: l.payee.toLowerCase(),
            client: l.client.toLowerCase(),
            amount: fromContractValue(l.amount, units),
            state: STATES[l.state] as LockState,
            deliverBy: Number(l.deliverBy),
            deliveredAt,
            reviewSeconds: Number(l.reviewSeconds),
            releasableAt: deliveredAt === null ? null : deliveredAt + Number(l.reviewSeconds),
          };
        })
        .sort((a, b) => a.lockId - b.lockId);
      const mirror = o.mirror === undefined ? (MIRRORS[chain.chainId] ?? null) : o.mirror;
      if (mirror) {
        const ev = { fetch: o.fetch ?? ((u: string) => fetch(u, { signal: AbortSignal.timeout(6000) })), mirror: mirror.replace(/\/+$/, ""), escrow: escrowAddress, now: (o.now ?? (() => Math.floor(Date.now() / 1000)))() };
        locks = await Promise.all(locks.map(async (l) => ({ ...l, ...(await lockEvents(ev, l)) })));
      }
    }
    return { ratingsAddress, escrowAddress, ratings, locks, scanned, totalLocks };
  };
}

// The production reader, or null when this server has no RPC URL or neither contract is configured.
export function chainTrustFromEnv(env: Record<string, string | undefined>): ChainTrust | null {
  const url = env.PCBX_CHAIN_RPC_URL?.trim();
  const ratings = env.PCBX_RATINGS_ADDRESS?.trim() || null;
  const escrow = env.PCBX_ESCROW_ADDRESS?.trim() || null;
  if (!url || (!ratings && !escrow)) return null;
  const client = createPublicClient({ transport: http(url, { timeout: 8000 }) });
  let read: ChainTrust;
  try {
    read = chainTrustFrom({ client, ratings, escrow, envUnits: env.PCBX_CHAIN_UNITS, ...(env.PCBX_MIRROR_URL?.trim() ? { mirror: env.PCBX_MIRROR_URL.trim() } : {}) });
  } catch (e) {
    // a misconfigured address shows on the page as a note; it must not take the whole website down at start
    const err = e as ChainTrustError;
    return async () => {
      throw err;
    };
  }
  // Errors from the node can echo the request URL: keep only a generic message.
  return async (jobId, manufacturers, chain) => {
    try {
      return await read(jobId, manufacturers, chain);
    } catch (e) {
      throw e instanceof ChainTrustError ? e : new ChainTrustError("the chain node did not answer the trust query");
    }
  };
}

// One plain sentence for a lock's state, relative to `now` (unix seconds): what has happened and what can happen next.
export function lockSentence(l: EscrowLock, now: number): string {
  const at = (t: number) => new Date(t * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  switch (l.state) {
    case "Locked":
      return now > l.deliverBy
        ? `Locked, but nothing was delivered by ${at(l.deliverBy)}: anyone can now return the money to the client.`
        : `Locked: the manufacturer must mark the board delivered by ${at(l.deliverBy)}, or the money goes back to the client.`;
    case "Delivered":
      return l.releasableAt !== null && now >= l.releasableAt
        ? "Delivered, and the review window has passed without a dispute: anyone can release the payment to the manufacturer."
        : `Delivered: the client can release now or dispute until ${l.releasableAt === null ? "the review window ends" : at(l.releasableAt)}; after that anyone can release.`;
    case "Disputed":
      return "Disputed by the client: the money is frozen until the board's verifier decides who gets it.";
    case "Released":
      return "Released: the manufacturer was paid from the lock.";
    case "Refunded":
      return "Refunded: the money went back to the client.";
  }
}

// "4.3 from 2 ratings" / "not rated yet (counts as 3)"
export function ratingSentence(r: ManufacturerRating): string {
  if (r.average === null) return "not rated yet (counts as 3)";
  return `${r.average.toFixed(1)} of 5 from ${r.count} rating${r.count === 1 ? "" : "s"}`;
}

// The lock's transactions that are known, in order: what the panel links ("Locked", "Delivered", "Released" or "Refunded").
export function lockSteps(l: EscrowLock): [string, string][] {
  const steps: [string, string | null | undefined][] = [["Locked", l.lockTx], ["Delivered", l.deliveredTx], [l.state === "Refunded" ? "Refunded" : "Released", l.settledTx]];
  return steps.filter((x): x is [string, string] => typeof x[1] === "string");
}

// Ratings for the marketplace's agent directory: each subject's record in its role (designer or manufacturer), read
// from the Ratings contract. Keyed by lowercase address.
export type ChainRatings = (subjects: { address: string; role: "designer" | "manufacturer" }[]) => Promise<Map<string, { count: number; average: number | null }>>;

export function chainRatingsFrom(o: { client: Reader; ratings: string }): ChainRatings {
  const at = o.ratings.trim().toLowerCase();
  if (!isAddress(at)) throw new ChainTrustError("PCBX_RATINGS_ADDRESS is not an address");
  return async (subjects) => {
    const out = new Map<string, { count: number; average: number | null }>();
    const unique = subjects.filter((s, i) => isAddress(s.address.toLowerCase()) && subjects.findIndex((x) => x.address.toLowerCase() === s.address.toLowerCase() && x.role === s.role) === i);
    await Promise.all(
      unique.map(async (s) => {
        const r = (await o.client.readContract({
          address: at as `0x${string}`, abi: ratingsAbi, functionName: "scoreOf", args: [s.address.toLowerCase() as `0x${string}`, RATING_ROLE[s.role]],
        })) as { count: bigint; sum: bigint; weight: bigint; weightedSum: bigint };
        const score: RatingScore = { count: Number(r.count), sum: Number(r.sum), weight: r.weight, weightedSum: r.weightedSum };
        out.set(s.address.toLowerCase(), { count: score.count, average: ratingAverage(score) });
      }),
    );
    return out;
  };
}

export function chainRatingsFromEnv(env: Record<string, string | undefined>): ChainRatings | null {
  const url = env.PCBX_CHAIN_RPC_URL?.trim();
  const ratings = env.PCBX_RATINGS_ADDRESS?.trim();
  if (!url || !ratings) return null;
  let read: ChainRatings;
  try {
    read = chainRatingsFrom({ client: createPublicClient({ transport: http(url, { timeout: 8000 }) }), ratings });
  } catch (e) {
    const err = e as ChainTrustError;
    return async () => {
      throw err;
    };
  }
  return async (subjects) => {
    try {
      return await read(subjects);
    } catch (e) {
      throw e instanceof ChainTrustError ? e : new ChainTrustError("the chain node did not answer the ratings query");
    }
  };
}
