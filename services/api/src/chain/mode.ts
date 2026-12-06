// Chain mode: the job board and the money are the JobBoard contract and native transfers on an EVM chain, and
// each agent signs its own transactions. The API then
//   - indexes the chain into its event log (indexer.ts), so GET /events and /events/stream serve it unchanged;
//   - reads jobs from the contract's stored state plus the events it has indexed (GET /jobs, /jobs/:id; no log scan per request)
//     and checks quote logs against it;
//   - refuses every job-board and ledger write with 409 CHAIN_MODE (routes.ts);
//   - keeps files, the registry and the signed quote logs.
// Settings come from the environment (chainSettings); nothing here logs the RPC URL, which may carry an API key.
import { ChainConfigError, EvmJobBoard, UnitsMismatchError, assertNotMainnet, checkUnitsForChain, parseStartBlock, resolveStartBlock, toRemoteError, unitsByName, unitsName, type Units } from "@fabswarm/adapter-evm";
import { RemoteError, type Address, type BoardEvent, type JobBoardPort, type JobView, type RegistryPort } from "@fabswarm/core";
import { createPublicClient, http, isAddress, type PublicClient, type Transport } from "viem";
import type { Db } from "../db.ts";
import { ApiError } from "../errors.ts";
import { eventsSince } from "../events.ts";
import { LocalRegistry } from "../registry.ts";
import { ChainIndexer } from "./indexer.ts";
import { payeeNamesFromEnv, registeredPayees, type PayeeNames } from "./payees.ts";

export interface ChainModeOptions {
  db: Db;
  rpcUrl: string;
  contract: Address;
  chainId: number;
  units: Units;
  startBlock: bigint;
  confirmations?: number;
  maxBlockRange?: number;
  memoTransfers?: boolean; // false: payments are x402, the indexer does not scan blocks for memo transfers (indexer.ts)
  backoffMs?: number;
  maxLag?: number; // /health is ok:false once the indexer is more than this many blocks behind the (confirmed) head (default 100)
  names?: PayeeNames; // the root and verifier names the payees are read under (default fabswarm.eth, verifier.fabswarm.eth)
  registry?: Pick<RegistryPort, "getText">; // where the payees are read (default: the API's own registry table in `db`)
  jobsCacheMs?: number; // how long GET /jobs may be answered from the last read (default 2000; 0 = never; the indexer's ingests also reset it)
  clock?: () => number; // milliseconds, for that cache (default Date.now)
  transport?: Transport; // default http(rpcUrl)
  log?: (line: string) => void;
}

export interface ChainHealth {
  status: 200 | 503;
  // lagging: why the indexer cannot be trusted to be current (too far behind, or its polls keep failing), else null.
  // ignoredMemoTransfers: memo transfers to a non-payee the indexer did not label as payments, since this process started.
  body: {
    ok: boolean; mode: "chain"; chainId: number; contract: Address; indexedBlock: number; head: number | null; lagging: string | null; ignoredMemoTransfers: number;
    waiting?: string; // only while the indexer has not started because the payee records are missing (startup.ts); lagging says it too
    units: "native" | "hedera" | "scaled" | "custom"; // the units the API is actually using (resolved: the default by chain id included); "custom" only for a pair PCBX_CHAIN_UNITS cannot name
  };
}

export interface ChainMode {
  board: JobBoardPort; // reads from the contract; every write throws 409 CHAIN_MODE
  indexer: ChainIndexer;
  setWaiting(reason: string | null): void; // startup.ts: the indexer is held back; /health answers 503 with this reason until it is null
  health(): Promise<ChainHealth>;
  keepJobsWarm(): () => void; // main.ts: reload GET /jobs' answer in the background before it expires (ChainBoardView.keepWarm)
}

export function createChainMode(o: ChainModeOptions): ChainMode {
  const transport = o.transport ?? http(o.rpcUrl);
  // cacheTime 0: viem otherwise caches eth_blockNumber for 4 s and the indexer would not see new blocks.
  const client = createPublicClient({ transport, cacheTime: 0 }) as PublicClient;
  const contract = o.contract.toLowerCase() as Address;
  const maxLag = o.maxLag ?? 100;
  const registry = o.registry ?? new LocalRegistry(o.db);
  const evm = new EvmJobBoard({ rpcUrl: o.rpcUrl, chainId: o.chainId, units: o.units, contractAddress: contract, fromBlock: o.startBlock, transport });
  const board = new ChainBoardView(evm, { ttlMs: o.jobsCacheMs ?? DEFAULT_JOBS_CACHE_MS, ...(o.clock ? { clock: o.clock } : {}), indexed: () => eventsSince(o.db, 0) });
  const indexer = new ChainIndexer({
    db: o.db, client, contract, chainId: o.chainId, units: o.units, startBlock: o.startBlock, payees: () => registeredPayees(registry, o.names), onIngest: () => board.invalidate(),
    ...(o.confirmations !== undefined ? { confirmations: o.confirmations } : {}),
    ...(o.maxBlockRange !== undefined ? { maxBlockRange: o.maxBlockRange } : {}),
    ...(o.memoTransfers !== undefined ? { memoTransfers: o.memoTransfers } : {}),
    ...(o.backoffMs !== undefined ? { backoffMs: o.backoffMs } : {}),
    ...(o.log ? { log: o.log } : {}),
  });
  let waiting: string | null = null;
  return {
    board,
    indexer,
    setWaiting(reason) {
      waiting = reason;
    },
    keepJobsWarm: () => board.keepWarm(),
    async health() {
      const indexedBlock = indexer.indexedBlock();
      if (waiting !== null) {
        let head: number | null = null;
        try {
          head = Number(await client.getBlockNumber());
        } catch {
          // the node being down is secondary to the reason the indexer is not running
        }
        return { status: 503, body: { ok: false, mode: "chain", chainId: o.chainId, contract, indexedBlock, head, lagging: waiting, waiting, ignoredMemoTransfers: indexer.ignoredMemoTransfers(), units: unitsName(o.units) } };
      }
      const base = { mode: "chain" as const, chainId: o.chainId, contract, indexedBlock, ignoredMemoTransfers: indexer.ignoredMemoTransfers(), units: unitsName(o.units) };
      let head: number;
      try {
        head = Number(await client.getBlockNumber());
      } catch {
        return { status: 503, body: { ok: false, ...base, head: null, lagging: "the node did not answer (RPC_ERROR)" } };
      }
      const failing = indexer.failing();
      const behind = head - (o.confirmations ?? 0) - indexedBlock;
      const lagging =
        failing.count >= FAILING_POLLS
          ? `${failing.count} polls in a row failed (${failing.code})`
          : behind > maxLag
            ? `the indexer is ${behind} blocks behind the head (more than ${maxLag})`
            : null;
      return { status: lagging ? 503 : 200, body: { ok: lagging === null, ...base, head, lagging } };
    },
  };
}

const FAILING_POLLS = 3; // consecutive failed polls before /health says so (one or two are a hiccup)

const refused = async (): Promise<never> => {
  throw new ApiError(409, "CHAIN_MODE");
};

// The contract's jobs, read through EvmJobBoard, with chain errors as the API's { code } answers (NO_JOB 404,
// RPC_ERROR 502). The writes are the actors' own transactions, never the API's.
//
// With `indexed` (chain mode always passes the API's own event log, which the indexer fills) a view is the contract's stored job plus
// the indexed events: a few eth_calls, no log scan, so a cold API answers GET /jobs/:id in about a second. Without it (or the pure unit
// tests) EvmJobBoard rescans the whole log from the deployment block: 35 s cold on Hedera testnet (6 Dec), against the website's 8 s.
// An event the indexer has not ingested yet is missing from the view until it is (GET /health says how far behind it is); the
// contract's stored fields (deadlines, settled, winner) are always read live.
//
// listJobs rescans the whole log, so GET /jobs would cost one full scan per request. Its answer is kept for ttlMs, and
// dropped (invalidate) whenever the indexer ingests a batch, so a new event shows at once. One load serves every caller
// that arrives while it runs; a failed load is not kept; the entry is stored when its load STARTS, so an invalidation that
// happens mid-load drops it and the stale answer is never served to later callers.
export const DEFAULT_JOBS_CACHE_MS = 2000;

export class ChainBoardView implements JobBoardPort {
  private readonly evm: EvmJobBoard;
  private readonly ttlMs: number;
  private readonly clock: () => number;
  private readonly indexed: (() => readonly BoardEvent[]) | undefined;
  private cached: { jobs: Promise<JobView[]>; at: number } | null = null;
  constructor(evm: EvmJobBoard, opts: { ttlMs?: number; clock?: () => number; indexed?: () => readonly BoardEvent[] } = {}) {
    this.evm = evm;
    this.ttlMs = opts.ttlMs ?? DEFAULT_JOBS_CACHE_MS;
    this.clock = opts.clock ?? Date.now;
    this.indexed = opts.indexed;
  }
  // The two contract reads, from the indexed events when there are any, else with the adapter's own log scan.
  private loadList(): Promise<JobView[]> {
    return this.indexed ? this.evm.listJobsFrom(this.indexed()) : this.evm.listJobs();
  }
  private loadOne(jobId: number): Promise<JobView> {
    return this.indexed ? this.evm.getJobFrom(jobId, this.indexed()) : this.evm.getJob(jobId);
  }
  private epoch = 0; // bumped by invalidate(): a background reload that started before it is dropped
  invalidate(): void {
    this.cached = null;
    this.epoch++;
  }
  // A job is read from the list the cache already holds: getJob on the contract rescans the whole log just as listJobs does (16-19 s from a
  // shared address, against the website's 8 s), so one job page must not cost a scan of its own. A job the list does not have (newer than the
  // cache) or a list that cannot be read falls back to the contract, which also gives NO_JOB for an id that does not exist.
  async getJob(jobId: number): Promise<JobView> {
    if (this.ttlMs > 0) {
      try {
        const hit = (await this.listJobs()).find((j) => j.jobId === jobId);
        if (hit) return hit;
      } catch {
        // fall through to a direct read
      }
    }
    return this.loadOne(jobId).catch(asApiError);
  }
  // Keeps the list warm: loads it now, then reloads it in the background at 80% of the TTL and swaps the new answer in only when it has
  // arrived, so no visitor waits for a rescan. A reload that failed is ignored (the old answer lives out its TTL); one that an invalidation
  // overtook is dropped. Returns the function that stops it. Off when the cache is off.
  keepWarm(): () => void {
    if (this.ttlMs <= 0) return () => {};
    if (!this.cached) this.listJobs().catch(() => {});
    const timer = setInterval(() => void this.reload(), Math.max(1, Math.floor(this.ttlMs * 0.8)));
    timer.unref();
    return () => clearInterval(timer);
  }
  private async reload(): Promise<void> {
    const epoch = this.epoch;
    let jobs: JobView[];
    try {
      jobs = await this.loadList();
    } catch {
      return;
    }
    if (epoch !== this.epoch) return;
    this.cached = { jobs: Promise.resolve(jobs), at: this.clock() };
  }
  listJobs(): Promise<JobView[]> {
    if (this.ttlMs <= 0) return this.loadList().catch(asApiError);
    const hit = this.cached;
    if (hit && this.clock() - hit.at < this.ttlMs) return hit.jobs;
    const entry = { jobs: this.loadList().catch(asApiError), at: this.clock() };
    this.cached = entry;
    entry.jobs.catch(() => {
      if (this.cached === entry) this.cached = null; // a failure is not an answer worth keeping
    });
    return entry.jobs;
  }
  events(sinceSeq: number): Promise<BoardEvent[]> {
    return this.evm.events(sinceSeq).catch(asApiError);
  }
  postJob = refused;
  commit = refused;
  reveal = refused;
  postScore = refused;
  finalize = refused;
  refund = refused;
  markPrinting = refused;
  markDone = refused;
}

function asApiError(e: unknown): never {
  const r = e instanceof RemoteError ? e : toRemoteError(e);
  const status = r.status === 400 || r.status === 404 || r.status === 409 ? r.status : 502;
  throw new ApiError(status, r.code);
}

// ---- settings from the environment

export interface ChainSettings {
  rpcUrl: string;
  contract: Address;
  startBlock?: bigint; // required except on a local dev chain (connectChain)
  chainId?: number; // default: asked of the node
  units?: Units; // default: by chain id (unitsFor)
  confirmations: number;
  pollMs: number;
  maxLag: number;
  jobsCacheMs?: number; // GET /jobs cache (default DEFAULT_JOBS_CACHE_MS)
  names?: PayeeNames; // PCBX_ROOT_NAME / PCBX_VERIFIER_NAME, only when one is set
  indexWaitSeconds?: number; // PCBX_CHAIN_INDEX_WAIT_SECONDS, only when set (startup.ts: default 120)
  allowMainnet?: true; // PCBX_ALLOW_MAINNET=1: Hedera mainnet (295) is refused without it (adapter-evm's assertNotMainnet)
  memoTransfers?: false; // PCBX_PAYMENTS=x402: no memo-transfer block scan (indexer.ts)
}

export class ChainSettingsError extends Error {
  readonly variable: string;
  constructor(variable: string, problem: string) {
    super(`${variable} ${problem}`);
    this.variable = variable;
  }
}

type Env = Readonly<Record<string, string | undefined>>;

// null when neither chain variable is set (phase-1 mode). Setting only one of the two is refused rather than
// quietly running the local board.
//   PCBX_CHAIN_RPC_URL, PCBX_JOBBOARD_ADDRESS   both required for chain mode
//   PCBX_CHAIN_START_BLOCK    the contract's deployment block; only seeds a fresh database's cursor. Required, except
//                             on a local dev chain (31337) where it defaults to 0: from genesis, the indexer would
//                             crawl a public chain's whole history block by block before showing anything
//   PCBX_CHAIN_INDEX_WAIT_SECONDS  how long main.ts holds the indexer back until the verifier's payee record is in the registry
//                             (default 120; 0 = do not wait); see startup.ts
//   PCBX_ROOT_NAME, PCBX_VERIFIER_NAME  the registry names the payees are read under (default fabswarm.eth, verifier.<root>)
//   PCBX_ALLOW_MAINNET        1 lets Hedera mainnet (chain 295) through; without it connectChain refuses it
//   PCBX_CHAIN_ID             optional; must match the node
//   PCBX_CHAIN_UNITS          native | hedera | scaled (default by chain id). scaled is DEMO / ANVIL ONLY (10^10 wei per unit on the wire and in
//                             the contract; it does not model Hedera's split). Refused when it does not fit the chain: checkUnitsForChain.
//   PCBX_CHAIN_CONFIRMATIONS  blocks to wait before reading one (default 0)
//   PCBX_CHAIN_POLL_MS        indexer poll interval (default 1000)
//   PCBX_CHAIN_MAX_LAG        /health turns ok:false beyond this many blocks behind (default 100)
//   PCBX_CHAIN_JOBS_CACHE_MS  how long GET /jobs may reuse its last read of the contract (default 2000; 0 = no cache)
//   PCBX_PAYMENTS             x402: payments are facilitator-settled CryptoTransfers, so the indexer reads only the blocks holding a
//                             contract log instead of every block (no native memo transfer to find)
export function chainSettings(env: Env): ChainSettings | null {
  const rpcUrl = env.PCBX_CHAIN_RPC_URL?.trim() ?? "";
  const contract = env.PCBX_JOBBOARD_ADDRESS?.trim() ?? "";
  if (!rpcUrl && !contract) return null;
  if (!rpcUrl) throw new ChainSettingsError("PCBX_CHAIN_RPC_URL", "is required in chain mode (PCBX_JOBBOARD_ADDRESS is set)");
  if (!contract) throw new ChainSettingsError("PCBX_JOBBOARD_ADDRESS", "is required in chain mode (PCBX_CHAIN_RPC_URL is set)");
  try {
    new URL(rpcUrl);
  } catch {
    throw new ChainSettingsError("PCBX_CHAIN_RPC_URL", "is not a URL");
  }
  if (!isAddress(contract, { strict: false })) throw new ChainSettingsError("PCBX_JOBBOARD_ADDRESS", "is not an address (0x and 40 hex digits)");
  const int = (name: string, dflt: number, min: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return dflt;
    if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < min) throw new ChainSettingsError(name, `must be an integer >= ${min}`);
    return Number(raw);
  };
  const unitsRaw = env.PCBX_CHAIN_UNITS?.trim();
  const units: Units | undefined = unitsRaw ? unitsByName(unitsRaw) : undefined;
  if (unitsRaw && !units) throw new ChainSettingsError("PCBX_CHAIN_UNITS", "must be native, hedera or scaled (scaled is demo/anvil only)");
  const chainId = env.PCBX_CHAIN_ID?.trim() ? int("PCBX_CHAIN_ID", 0, 1) : undefined;
  const startBlock = fromConfig(() => parseStartBlock(env.PCBX_CHAIN_START_BLOCK));
  const indexWaitSeconds = env.PCBX_CHAIN_INDEX_WAIT_SECONDS?.trim() ? int("PCBX_CHAIN_INDEX_WAIT_SECONDS", 0, 0) : undefined;
  const jobsCacheMs = env.PCBX_CHAIN_JOBS_CACHE_MS?.trim() ? int("PCBX_CHAIN_JOBS_CACHE_MS", 0, 0) : undefined;
  return {
    rpcUrl,
    contract: contract.toLowerCase() as Address,
    ...(startBlock !== undefined ? { startBlock } : {}),
    ...(chainId !== undefined ? { chainId } : {}),
    ...(units ? { units } : {}),
    ...(jobsCacheMs !== undefined ? { jobsCacheMs } : {}),
    ...(indexWaitSeconds !== undefined ? { indexWaitSeconds } : {}),
    ...(env.PCBX_ROOT_NAME?.trim() || env.PCBX_VERIFIER_NAME?.trim() ? { names: payeeNamesFromEnv(env) } : {}),
    ...(env.PCBX_ALLOW_MAINNET?.trim() === "1" ? { allowMainnet: true as const } : {}),
    ...(env.PCBX_PAYMENTS?.trim() === "x402" ? { memoTransfers: false as const } : {}),
    confirmations: int("PCBX_CHAIN_CONFIRMATIONS", 0, 0),
    pollMs: int("PCBX_CHAIN_POLL_MS", 1000, 10),
    maxLag: int("PCBX_CHAIN_MAX_LAG", 100, 1),
  };
}

// adapter-evm owns the rules shared with chainPortsFromEnv (start block, mainnet); its ChainConfigError becomes this
// module's ChainSettingsError (same variable, same wording).
function fromConfig<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof ChainConfigError) throw new ChainSettingsError(e.variable, e.problem);
    throw e;
  }
}

// Ask the node for its chain id (checked against PCBX_CHAIN_ID) and make sure the contract is there, then build the
// chain mode. Errors name the variable, never the URL.
export async function connectChain(s: ChainSettings, db: Db, log: (line: string) => void, transport?: Transport): Promise<ChainMode> {
  const probe = createPublicClient({ transport: transport ?? http(s.rpcUrl), cacheTime: 0 });
  let chainId: number;
  try {
    chainId = await probe.getChainId();
  } catch {
    throw new ChainSettingsError("PCBX_CHAIN_RPC_URL", "did not answer eth_chainId");
  }
  if (s.chainId !== undefined && s.chainId !== chainId) throw new ChainSettingsError("PCBX_CHAIN_ID", `is ${s.chainId} but the node is chain ${chainId}`);
  fromConfig(() => assertNotMainnet(chainId, { PCBX_ALLOW_MAINNET: s.allowMainnet ? "1" : undefined }));
  let units: Units;
  try {
    units = checkUnitsForChain(chainId, s.units);
  } catch (e) {
    if (e instanceof UnitsMismatchError) throw new ChainSettingsError("PCBX_CHAIN_UNITS", e.message.replace(/^PCBX_CHAIN_UNITS=/, ""));
    throw new ChainSettingsError("PCBX_CHAIN_UNITS", `must be set for chain ${chainId} (native, hedera or scaled; scaled is demo/anvil only)`);
  }
  let code: string | undefined;
  try {
    code = await probe.getCode({ address: s.contract });
  } catch {
    throw new ChainSettingsError("PCBX_CHAIN_RPC_URL", "did not answer eth_getCode");
  }
  if (!code || code === "0x") throw new ChainSettingsError("PCBX_JOBBOARD_ADDRESS", `has no contract code on chain ${chainId}`);
  const startBlock = fromConfig(() => resolveStartBlock(chainId, s.startBlock));
  return createChainMode({
    db, rpcUrl: s.rpcUrl, contract: s.contract, chainId, units, startBlock, confirmations: s.confirmations, maxLag: s.maxLag, log, ...(s.jobsCacheMs !== undefined ? { jobsCacheMs: s.jobsCacheMs } : {}), ...(s.names ? { names: s.names } : {}), ...(s.memoTransfers === false ? { memoTransfers: false } : {}),
    ...(transport ? { transport } : {}),
  });
}
