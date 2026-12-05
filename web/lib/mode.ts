// What the pages say about the mode the market runs in: phase 1 (local board and ledger), chain mode (the JobBoard
// contract on a chain, indexed by the API), or unknown (the API's /health could not be read, so nobody can say).
// Pure: the pages read /health through api.chain() and pass the answer in.
//
// The unit of an amount is not always HBAR. It follows the chain's units: `hedera` (Hedera chain ids; HBAR, integer tinybars),
// `scaled` (the local demo chain, scaled so a tinybar is 10^10 wei; HBAR-sized) and `native` (ETH, integer wei). The units come
// from /health when the API reports them, else from the website's own PCBX_CHAIN_UNITS, else from the chain id (Hedera ids only).
import { HEDERA_CHAIN_IDS, LOCAL_DEV_CHAIN_IDS } from "@fabswarm/adapter-evm";
import type { ChainInfo } from "./api.ts";

export type ChainUnits = "native" | "hedera" | "scaled";
// Tachi (Bitcoin Signet, SatVM): the JobBoardToken escrows bounties in tFAB (8 decimals, the same scale as tinybars) and
// every fee and print is x402 from the payer's capped AgentWallet. Kept here as a number so the site does not load the adapter.
export const TACHI_CHAIN_ID = 1413695561;
// null: /health answered and the API is in phase 1. "unknown": /health could not be read.
export type ModeInput = ChainInfo | null | "unknown";

export interface ModeText {
  name: string; // one line for the /stack lede and the /control header
  control: string; // what the control panel's money is
  footer: string; // the site footer's first sentence
  explorerNone: string; // what follows "none:" on /stack when no transaction link template is set
  contract: string | null;
  chainId: number | null;
}

export function parseUnits(v: string | null | undefined): ChainUnits | null {
  const s = v?.trim().toLowerCase();
  return s === "native" || s === "hedera" || s === "scaled" ? s : null;
}

// The chain's units: a Hedera chain id is always `hedera` (the API refuses anything else there), else what /health
// reported, else the website's own PCBX_CHAIN_UNITS, else unknown.
export function chainUnits(chain: ChainInfo, hint?: string | null): ChainUnits | null {
  if (HEDERA_CHAIN_IDS.includes(chain.chainId)) return "hedera";
  return parseUnits(chain.units) ?? parseUnits(hint);
}

function amountSentence(units: ChainUnits | null): string {
  switch (units) {
    case "hedera":
      return "Amounts are HBAR, written as integer tinybars underneath (hover an amount to see them).";
    case "scaled":
      return "Amounts are HBAR-sized: this chain is scaled so one tinybar is 10^10 wei, and they are written as integer tinybars underneath (hover an amount to see them).";
    case "native":
      return "Amounts are ETH, the chain's native coin, written as integer wei underneath; this site's amount formatting is built for tinybars, so read an amount as raw wei.";
    default:
      return "Amounts are integers in the chain's own units; neither the API nor this site's settings say which, so read them as raw values.";
  }
}

function explorerSentence(chainId: number): string {
  if (chainId === TACHI_CHAIN_ID) return "no link template is set, so Tachi transactions are plain text here (set PCBX_EXPLORER_TX_URL=https://signet.tachibtcscan.com/tx/{rawtx}).";
  if (LOCAL_DEV_CHAIN_IDS.includes(chainId)) return "a local chain's transactions belong to no public explorer.";
  if (HEDERA_CHAIN_IDS.includes(chainId)) return "no link template is set, so Hedera transactions are plain text here (Hedera has public explorers).";
  return `no link template is set, so chain ${chainId}'s transactions are plain text here.`;
}

// ensRoot: the ENS root the registry is read from (PCBX_REGISTRY=ens), or null when the registry is the API's.
export function modeText(chain: ModeInput, unitsHint?: string | null, ensRoot?: string | null): ModeText {
  const ens = ensRoot ? `names, rules and rate cards are read from ENS on Sepolia (${ensRoot})` : null;
  if (chain === "unknown") {
    return {
      name: "Mode unknown: the API is not reachable, so this site cannot tell whether the job board is local or a chain contract.",
      control: "Local only. The API is not reachable, so it is unknown whether this panel's money is a local ledger or a chain; nothing works until the API answers.",
      footer: "Mode unknown: the API is not reachable (its /health cannot be read), so this site cannot say whether the job board is local or on a chain. Amounts are integers in the API's own units.",
      explorerNone: "the API is not reachable, so the kind of transaction ids is unknown.",
      contract: null,
      chainId: null,
    };
  }
  if (chain === null) {
    return {
      name: ens ? `Phase 1: a local ledger and a local job board; ${ens}.` : "Phase 1: a local ledger, a local job board and a local registry. No chain.",
      control: "Local only. It moves demo ledger funds with the client key from the env file, which never leaves the server.",
      footer: ens
        ? `Phase 1: the job board and the ledger are local; ${ens}. Amounts are HBAR, written as integer tinybars underneath (hover an amount to see them).`
        : "Phase 1: the job board, the ledger and the registry are local, and no chain is involved. Amounts are HBAR, written as integer tinybars underneath (hover an amount to see them).",
      explorerNone: "phase 1 ledger ids belong to no public explorer.",
      contract: null,
      chainId: null,
    };
  }
  if (chain.chainId === TACHI_CHAIN_ID) {
    return {
      name: `Tachi mode: the job board is the JobBoardToken contract on Tachi (Bitcoin Signet, chain ${TACHI_CHAIN_ID}); the API indexes its events. Bounties are escrowed in tFAB; fees and prints are x402 payments from each payer's capped AgentWallet.`,
      control: `Local only. It signs Tachi transactions with the client key from the env file, which never leaves the server; gas is paid in sats from the key's own VTXOs. Each step waits for a Tachi block (about 5 s).`,
      footer: `Tachi mode: the job board is a contract on Tachi (Bitcoin Signet), bounties are tFAB held by the contract, and fees and prints are x402 payments that each payer's AgentWallet checks against its owner's caps and payee list; ${ens ? `${ens}, and the files are on the API` : "the registry and the files are on the API"}. Amounts are tFAB (a test token with 8 decimals), written as integer base units underneath.`,
      explorerNone: explorerSentence(chain.chainId),
      contract: chain.contract,
      chainId: chain.chainId,
    };
  }
  const units = chainUnits(chain, unitsHint);
  return {
    name: `Chain mode: the job board is the JobBoard contract on chain ${chain.chainId}; the API indexes its events. Payments are native transfers on that chain.`,
    control: `Local only. It signs transactions on chain ${chain.chainId} with the client key from the env file, which never leaves the server. Each step is a real transaction, so it waits for a block.`,
    footer: `Chain mode: the job board is a contract on chain ${chain.chainId} and money moves as transfers on it; ${ens ? `${ens}, and the files are on the API` : "the registry and the files are on the API"}. ${amountSentence(units)}`,
    explorerNone: explorerSentence(chain.chainId),
    contract: chain.contract,
    chainId: chain.chainId,
  };
}

// Reads the API's mode; a read that fails (the API is down, or /health cannot be read) is "unknown", never phase 1.
export async function probeMode(read: () => Promise<ChainInfo | null>): Promise<ModeInput> {
  try {
    return await read();
  } catch {
    return "unknown";
  }
}
