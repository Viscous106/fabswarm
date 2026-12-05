// The Tachi ports for one agent, built from the environment. PCBX_CHAIN=tachi switches a service onto Tachi signet:
//
//   PCBX_CHAIN=tachi          required to use this; anything else leaves the service on its other chain modes
//   PCBX_TACHI_RPC_URL        optional; default the public signet daemon
//   PCBX_TACHI_DEPLOYMENT     optional; default deploy/tachi/signet.json (what `tachi deploy` wrote: board, token, wallets)
//   PCBX_TACHI_PERMIT2        optional; 1 posts bounties with one Permit2 signature (postJobWithPermit2) instead of
//                             approving the board. Needs a deployment whose board has a Permit2 (`permit2` in the file).
//   PCBX_PAYMENTS             unset or x402. Tachi contracts cannot hold native value, so every fee and print is paid
//                             as x402 in the deployment's token through the payer's AgentWallet; there is no other mode.
//
// The agent's key (its PCBX_AGENT_KEY, one of the PCBX_TACHI_KEY_* that `tachi keys` made) must be even-y (keys.ts).
// It signs this agent's own board transactions (its gas comes from its own VTXOs) and, for a payer, its x402 payments.
// Nothing here prints the key.
import { EvmRatings, makeClients } from "@fabswarm/adapter-evm";
import type { Address, PaymentsPort, RatingsPort } from "@fabswarm/core";
import type { PaidEnv } from "@fabswarm/core/server";
import type { MiddlewareHandler } from "hono";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { TachiJobBoard } from "./board.ts";
import { openTachiFileClaims } from "./claims.ts";
import { DEPLOYMENT_FILE, loadDeployment, type TachiDeployment } from "./deployment.ts";
import { tachiAccount } from "./keys.ts";
import { SIGNET_RPC, TachiRpc } from "./rpc.ts";
import { TachiSender } from "./sender.ts";
import { TACHI_CHAIN_ID, tachiTransport } from "./transport.ts";
import { requireTachiPayment, TACHI_NETWORK, TachiX402Payments, tachiPaymentRefOf, type TachiSellerOptions } from "./x402.ts";

type Env = Readonly<Record<string, string | undefined>>;

export class TachiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TachiConfigError";
  }
}

export function tachiModeFromEnv(env: Env): boolean {
  const v = env.PCBX_CHAIN?.trim();
  if (!v) return false;
  if (v !== "tachi") throw new TachiConfigError(`PCBX_CHAIN=${v} is not known; the only value is tachi (leave it unset for the other chain modes)`);
  if (env.PCBX_CHAIN_RPC_URL?.trim() || env.PCBX_JOBBOARD_ADDRESS?.trim()) throw new TachiConfigError("PCBX_CHAIN=tachi takes its board from the Tachi deployment: unset PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS");
  const p = env.PCBX_PAYMENTS?.trim();
  if (p && p !== "x402") throw new TachiConfigError(`PCBX_PAYMENTS=${p}: on Tachi every payment is x402 through an AgentWallet`);
  return true;
}

// What a seller (manufacturer, verifier) plugs into its app in place of its other payment gates.
export interface PaymentGate {
  middleware(getRequirements: TachiSellerOptions["getRequirements"]): MiddlewareHandler<PaidEnv>;
  refOf(signatureHeader: string): string | null; // the paymentRef the middleware will hand the handler for this header
}

export interface TachiPorts {
  board: TachiJobBoard;
  payments: PaymentsPort; // signs x402 payments from this agent's AgentWallet; refuses when it has none
  network: string; // what requirements carry as `network`
  asset: Address; // the token address requirements carry as `asset`
  address: Address;
  deployment: TachiDeployment;
  rpc: TachiRpc;
  sender: TachiSender;
  ratings?: RatingsPort; // the deployment's Ratings contract, signed with this agent's key; absent if not deployed
  // claimsFile: this seller's durable claim store (claims.ts), its only one. settle: before (a print) or after (a fee).
  sellerGate(o: { claimsFile: string; settle: "before" | "after"; handlerBudgetSeconds?: number }): Promise<PaymentGate>;
}

export function tachiPortsFromEnv(env: Env, o: { key: string }): TachiPorts {
  const file = env.PCBX_TACHI_DEPLOYMENT?.trim() || DEPLOYMENT_FILE;
  const deployment = loadDeployment(file);
  if (!deployment) throw new TachiConfigError(`no Tachi deployment at ${file}: run \`tachi deploy\` (packages/adapter-tachi/scripts/tachi.ts) or set PCBX_TACHI_DEPLOYMENT`);
  if (!deployment.complete) throw new TachiConfigError(`the Tachi deployment at ${file} is part-way: rerun \`tachi deploy\` to finish it`);
  let account;
  try {
    account = tachiAccount(o.key);
  } catch (e) {
    throw new TachiConfigError(`the agent key cannot act on Tachi: ${(e as Error).message}`);
  }
  const rpc = new TachiRpc({ baseUrl: env.PCBX_TACHI_RPC_URL?.trim() || deployment.rpc || SIGNET_RPC });
  const sender = new TachiSender({ rpc, keys: [o.key] });
  const transport = tachiTransport({ rpc, sender });
  const permit2 = env.PCBX_TACHI_PERMIT2?.trim();
  if (permit2 && permit2 !== "1" && permit2 !== "0") throw new TachiConfigError(`PCBX_TACHI_PERMIT2=${permit2}: use 1 (or leave it unset)`);
  if (permit2 === "1" && !deployment.permit2) throw new TachiConfigError(`PCBX_TACHI_PERMIT2=1, but the board in ${file} has no Permit2 (redeploy with plan.permit2)`);
  const board = new TachiJobBoard({
    transport, rpcUrl: rpc.baseUrl, board: deployment.board as Address, token: deployment.token as Address,
    actors: [account.address as Address], fromBlock: BigInt(deployment.startHeight),
    ...(permit2 === "1" ? { permit2: { address: deployment.permit2 as Address, signer: privateKeyToAccount(o.key as Hex) } } : {}),
  });
  const wallet = Object.values(deployment.wallets).find((w) => w?.agent.toLowerCase() === account.address);
  const payments: PaymentsPort = wallet
    ? new TachiX402Payments({ key: o.key as Hex, wallet: wallet.address as Address, token: deployment.token as Address })
    : { pay: async () => { throw new Error(`${account.address} has no AgentWallet in the Tachi deployment, so it cannot pay`); } };
  const ratings = deployment.ratings
    ? new EvmRatings({ clients: makeClients({ rpcUrl: rpc.baseUrl, chainId: TACHI_CHAIN_ID, transport, accounts: [account.address as Address], pollingInterval: 1_000 }), address: deployment.ratings as Address })
    : undefined;
  return {
    ...(ratings ? { ratings } : {}),
    board, payments, network: TACHI_NETWORK, asset: deployment.token.toLowerCase() as Address, address: account.address as Address, deployment, rpc, sender,
    sellerGate: async (g) => {
      const claims = await openTachiFileClaims(g.claimsFile);
      const budget = g.handlerBudgetSeconds ? { handlerBudgetSeconds: g.handlerBudgetSeconds } : {};
      return {
        middleware: (getRequirements) =>
          requireTachiPayment({ getRequirements, rpc, sender, payTo: account.address as Address, claims, settle: g.settle, ...budget }) as unknown as MiddlewareHandler<PaidEnv>,
        refOf: tachiPaymentRefOf,
      };
    },
  };
}

