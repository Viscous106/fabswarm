// The FabSwarm deployment on Tachi signet, as `tachi deploy` writes it (deploy/tachi/signet.json, committed: addresses
// and transaction hashes only, no secrets). Services read it so that nobody copies addresses by hand.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The agents that hold their own Tachi key. client: posts jobs, pays prints. d1..d3: designers. verifier: scores
// layouts, sells checks. mill: the real manufacturer (the Ender). sim: the SIMULATED manufacturer.
export const AGENTS = ["client", "d1", "d2", "d3", "verifier", "mill", "sim"] as const;
export type AgentId = (typeof AGENTS)[number];

export const DEPLOYMENT_FILE = process.env.PCBX_TACHI_DEPLOYMENT?.trim() || resolve(dirname(fileURLToPath(import.meta.url)), "../../../deploy/tachi/signet.json");

export interface WalletDeployment {
  address: string; // the AgentWallet contract
  agent: string; // the key allowed to sign its payments
  payees: string[]; // the only sellers it pays
  perPayment: string; // token base units (8 decimals)
  daily: string;
}

export interface TachiDeployment {
  network: "tachi-signet";
  chainId: number;
  rpc: string;
  explorer: string;
  startHeight: number; // index logs from here
  funder: string; // owns the board and the wallets, mints the test token
  token: string; // tFAB, the test ERC-20 bounties and x402 payments use
  views: string;
  board: string; // JobBoardToken
  permit2?: string; // the Permit2 (SignatureTransfer) the board uses for postJobWithPermit2; absent: the board has none
  ratings?: string; // Ratings next to the board (`tachi ratings` deploys it); absent until then
  agents: Record<AgentId, string>; // EVM addresses
  wallets: Partial<Record<AgentId, WalletDeployment>>;
  txs: Record<string, string>; // step -> transaction hash, for the explorer
  complete: boolean; // false while a deploy is part-way (rerunning `deploy` resumes it)
}

export function loadDeployment(file = DEPLOYMENT_FILE): TachiDeployment | null {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as TachiDeployment;
}

export function saveDeployment(d: TachiDeployment, file = DEPLOYMENT_FILE) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(d, null, 2)}\n`);
}
