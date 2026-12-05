// The server-side wiring: environment, one API client, and the page loaders with React's per-request cache.
// Import this only from server components and route handlers.
import { describeRegistry, registryFromEnv } from "@fabswarm/adapter-ens";
import { cache } from "react";
import { createApi } from "./api.ts";
import { chainBalancesFromEnv } from "./chainBalances.ts";
import { chainRatingsFromEnv, chainTrustFromEnv } from "./trust.ts";
import { explainApiFailure, type ApiProblem } from "./apiProblem.ts";
import { explorerTxUrl, parseExplorerTemplate } from "./explorer.ts";
import { DEFAULT_ROOT_NAME } from "./keys.ts";
import { createLoaders } from "./loaders.ts";

const apiUrl = (process.env.PCBX_API_URL ?? "http://localhost:8787").replace(/\/+$/, "");

export const config = {
  // Where this server reads from.
  apiUrl,
  // What a visitor's browser or shell can reach: file links and copyable commands. Defaults to apiUrl; set it when
  // the website reaches the API on a private address.
  publicApiUrl: (process.env.PCBX_PUBLIC_API_URL ?? apiUrl).replace(/\/+$/, ""),
  rootName: process.env.PCBX_ROOT_NAME ?? DEFAULT_ROOT_NAME,
  // PCBX_EXPLORER_TX_URL, e.g. https://hashscan.io/testnet/transaction/{tx}. Unset (phase 1): transactions are not linked.
  explorer: parseExplorerTemplate(process.env.PCBX_EXPLORER_TX_URL),
  // Where names, rules and rate cards come from: the API (phase 1) or ENS on Sepolia (PCBX_REGISTRY=ens).
  registry: describeRegistry(process.env),
  ensRegistry: (process.env.PCBX_REGISTRY ?? "api") === "ens",
  // The ENS root the registry is read from, for the mode sentences; null when the registry is the API's.
  ensRoot: (process.env.PCBX_REGISTRY ?? "api") === "ens" ? (process.env.PCBX_ENS_ROOT ?? "fabswarm.eth").toLowerCase() : null,
};

const ens = registryFromEnv(process.env);
export const api = createApi({ apiUrl: config.apiUrl, ...(ens ? { registry: ens } : {}) });
// Chain mode: /flow reads balances from the node through this server's PCBX_CHAIN_RPC_URL (never shown on a page).
export const loaders = createLoaders(api, { ...config, chainBalances: chainBalancesFromEnv(process.env), chainTrust: chainTrustFromEnv(process.env), chainRatings: chainRatingsFromEnv(process.env) }, cache);

// The block-explorer link for a ledger or chain transaction reference, or null when no explorer is configured.
export const txHref = (tx: string): string | null => explorerTxUrl(config.explorer.template, tx);

export const fileHref = (hash: string): string => `${config.publicApiUrl}/files/${encodeURIComponent(hash)}`;

// Runs a page's loader. A failure to reach or read the API (no answer, another program on the port, a non-2xx answer,
// a chain indexer behind) becomes { down: true, problem } so the page can say what went wrong and how to fix it;
// anything else is a real bug and is thrown.
export async function guard<T>(fn: () => Promise<T>): Promise<{ down: false; value: T } | { down: true; problem: ApiProblem }> {
  try {
    return { down: false, value: await fn() };
  } catch (e) {
    const problem = await explainApiFailure(e, config.apiUrl);
    if (problem) return { down: true, problem };
    throw e;
  }
}
