// The context every kit function takes: where the API is, who we are, the ports, and the budget.
//   ctx = { apiUrl, account, ports, budget, network?, asset?, links?, fetch?, now?, ratings? }
// `account` is a viem account made from PCBX_AGENT_KEY (0x + 32 bytes hex). On the job board and in every signed
// record the agent uses its LOWERCASED address (lowerAddress), because that is the one form the API stores.
// `network` and `asset` are what a payment requirement must name to be accepted (default local/HBAR; a chain context
// uses e.g. chain:31337 and the chain's native asset). `links` makes the status links chain-aware (an explorer); with
// none the kit points at the local API. `ports` can be replaced wholesale (a chain context passes ports built from
// adapter-evm's chainPortsFromEnv; the kit itself never imports it).
// `fetch` is injectable so tests can route the manufacturers' and the verifier's URLs (read from the registry's
// agent-endpoint[web]) to in-process apps; `now` is unix seconds, injectable for deadlines and the budget's day.
// `ratings` is the on-chain Ratings contract (chain mode with PCBX_RATINGS_ADDRESS, or Tachi's deployment): get_quotes reads
// each manufacturer's score from it and rate_job writes the client's ratings. Without it nothing is rated or read.
import type { EscrowPort } from "./release.ts";
import {
  HttpFiles, HttpJobBoard, HttpRegistry, LedgerPayments, withApiToken,
  type Address, type FilesPort, type JobBoardPort, type PaymentsPort, type RatingsPort, type RegistryPort,
} from "@fabswarm/core";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { DEFAULT_POLICY, openBudget, type BudgetGuard, type Policy } from "./budget.ts";
import { kitHome } from "./state.ts";

export interface KitPorts {
  board: JobBoardPort;
  files: FilesPort;
  registry: RegistryPort;
  payments: PaymentsPort;
}

export const DEFAULT_NETWORK = "local";
export const DEFAULT_ASSET = "HBAR";

export interface KitLinks {
  job(jobId: number): string;
  file(hash: string): string;
  tx(ref: string): string;
}

export interface KitCtx {
  apiUrl: string;
  account: Pick<PrivateKeyAccount, "address" | "signMessage">;
  ports: KitPorts;
  budget: BudgetGuard;
  network?: string; // default "local"
  asset?: string; // default "HBAR"
  links?: KitLinks;
  fetch?: typeof fetch;
  now?: () => number; // unix seconds; default is the wall clock
  ratings?: RatingsPort; // on-chain reputation; absent: quotes carry no rating and rate_job refuses
  escrow?: EscrowPort; // the PrintEscrow (PCBX_ESCROW_ADDRESS): release_print pays the manufacturer after PrintDone; absent: it refuses
}

export const lowerAddress = (ctx: Pick<KitCtx, "account">): Address => ctx.account.address.toLowerCase() as Address;
export const networkOf = (ctx: Pick<KitCtx, "network">): string => ctx.network ?? DEFAULT_NETWORK;
export const assetOf = (ctx: Pick<KitCtx, "asset">): string => ctx.asset ?? DEFAULT_ASSET;
export const fetchOf = (ctx: Pick<KitCtx, "fetch">): typeof fetch => ctx.fetch ?? fetch;
export const nowOf = (ctx: Pick<KitCtx, "now">): number => (ctx.now ?? (() => Math.floor(Date.now() / 1000)))();

export interface CreateCtxOptions {
  apiUrl: string;
  key: `0x${string}`;
  home?: string; // default $PCBX_KIT_HOME or ~/.fabswarm-kit
  policy?: Partial<Policy>;
  ports?: KitPorts; // replaces the HTTP ports (chain mode)
  network?: string;
  asset?: string;
  links?: KitLinks;
  fetch?: typeof fetch;
  // PCBX_API_TOKEN: the bearer a read-only API (PCBX_WRITE_TOKEN there) wants for POST /files and POST /logs/quote. Default: the process's PCBX_API_TOKEN.
  // It goes only to the API's own origin (withApiToken), never to a manufacturer.
  apiToken?: string;
  now?: () => number;
  // Where names, rules and rate cards are read. Default: the market API's registry (phase 1). Phase 3 passes an
  // ENS reader, so the client checks quotes against records it read from the chain itself, not through our API.
  registry?: RegistryPort;
  ratings?: RatingsPort; // the Ratings contract next to the board, signed with this agent's key
  escrow?: EscrowPort; // the PrintEscrow next to the board, signed with this agent's key
}

// A state file that cannot be read does not throw here: the ctx gets a budget that refuses to spend and reports the
// error (see state.ts), so the MCP server still starts and the user sees why.
export function createCtx(o: CreateCtxOptions): KitCtx {
  if (!/^0x[0-9a-fA-F]{64}$/.test(o.key)) throw new Error("PCBX_AGENT_KEY must be a 0x-prefixed 32-byte private key (64 hex digits).");
  // A host that supplies its own ports (a chain) must say which network and asset its payments use: defaulting to
  // local/HBAR would accept a seller's local quote and pay real value that the seller's chain verifier then refuses.
  if (o.ports && (!o.network || !o.asset)) {
    throw new Error(`createCtx: when ports are supplied, network and asset must be given explicitly (missing: ${[!o.network && "network", !o.asset && "asset"].filter(Boolean).join(", ")}); they are not defaulted to local/HBAR.`);
  }
  const token = o.apiToken ?? process.env.PCBX_API_TOKEN;
  const f = withApiToken(o.fetch ?? fetch, o.apiUrl, token);
  const budget = openBudget(o.home ?? kitHome(), { ...DEFAULT_POLICY, ...o.policy }, o.now);
  return {
    apiUrl: o.apiUrl,
    account: privateKeyToAccount(o.key),
    ports: o.ports ? (o.registry ? { ...o.ports, registry: o.registry } : o.ports) : { board: new HttpJobBoard(o.apiUrl, f), files: new HttpFiles(o.apiUrl, f), registry: o.registry ?? new HttpRegistry(o.apiUrl, f), payments: new LedgerPayments(o.apiUrl, f) },
    budget,
    network: o.network ?? DEFAULT_NETWORK,
    asset: o.asset ?? DEFAULT_ASSET,
    ...(o.links ? { links: o.links } : {}),
    ...(o.fetch || token ? { fetch: f } : {}),
    ...(o.now ? { now: o.now } : {}),
    ...(o.ratings ? { ratings: o.ratings } : {}),
    ...(o.escrow ? { escrow: o.escrow } : {}),
  };
}
