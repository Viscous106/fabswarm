// The context every kit function takes: where the API is, who we are, the ports, and the budget.
//   ctx = { apiUrl, account, ports, budget, fetch?, now? }
// `account` is a viem account made from PCBX_AGENT_KEY (0x + 32 bytes hex). On the job board and in every signed
// record the agent uses its LOWERCASED address (lowerAddress), because that is the one form the API stores.
// `fetch` is injectable so tests can route the manufacturers' and the verifier's URLs (read from the registry's
// agent-endpoint[web]) to in-process apps; `now` is unix seconds, injectable for deadlines and the budget's day.
import {
  HttpFiles, HttpJobBoard, HttpRegistry, LedgerPayments,
  type Address, type FilesPort, type JobBoardPort, type PaymentsPort, type RegistryPort,
} from "@pcbx/core";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { DEFAULT_POLICY, openBudget, type BudgetGuard, type Policy } from "./budget.ts";
import { kitHome } from "./state.ts";

export interface KitPorts {
  board: JobBoardPort;
  files: FilesPort;
  registry: RegistryPort;
  payments: PaymentsPort;
}

export interface KitCtx {
  apiUrl: string;
  account: Pick<PrivateKeyAccount, "address" | "signMessage">;
  ports: KitPorts;
  budget: BudgetGuard;
  fetch?: typeof fetch;
  now?: () => number; // unix seconds; default is the wall clock
}

export const lowerAddress = (ctx: Pick<KitCtx, "account">): Address => ctx.account.address.toLowerCase() as Address;
export const fetchOf = (ctx: Pick<KitCtx, "fetch">): typeof fetch => ctx.fetch ?? fetch;
export const nowOf = (ctx: Pick<KitCtx, "now">): number => (ctx.now ?? (() => Math.floor(Date.now() / 1000)))();

export interface CreateCtxOptions {
  apiUrl: string;
  key: `0x${string}`;
  home?: string; // default $PCBX_KIT_HOME or ~/.pcbx-kit
  policy?: Partial<Policy>;
  fetch?: typeof fetch;
  now?: () => number;
  // Where names, rules and rate cards are read. Default: the market API's registry (phase 1). Phase 3 passes an
  // ENS reader, so the client checks quotes against records it read from the chain itself, not through our API.
  registry?: RegistryPort;
}

// A state file that cannot be read does not throw here: the ctx gets a budget that refuses to spend and reports the
// error (see state.ts), so the MCP server still starts and the user sees why.
export function createCtx(o: CreateCtxOptions): KitCtx {
  if (!/^0x[0-9a-fA-F]{64}$/.test(o.key)) throw new Error("PCBX_AGENT_KEY must be a 0x-prefixed 32-byte private key (64 hex digits).");
  const f = o.fetch ?? fetch;
  const budget = openBudget(o.home ?? kitHome(), { ...DEFAULT_POLICY, ...o.policy }, o.now);
  return {
    apiUrl: o.apiUrl,
    account: privateKeyToAccount(o.key),
    ports: { board: new HttpJobBoard(o.apiUrl, f), files: new HttpFiles(o.apiUrl, f), registry: o.registry ?? new HttpRegistry(o.apiUrl, f), payments: new LedgerPayments(o.apiUrl, f) },
    budget,
    ...(o.fetch ? { fetch: o.fetch } : {}),
    ...(o.now ? { now: o.now } : {}),
  };
}
