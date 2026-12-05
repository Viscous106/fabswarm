// The chain-mode ports for one actor, built from the environment. Services call chainPortsFromEnv(process.env, { key })
// once at startup with the actor's own private key (read from a key file or a secret variable by the caller, never
// from a variable named here) and get the job board, the payer and the payment verifier over one chain.
//
//   PCBX_CHAIN_RPC_URL     JSON-RPC endpoint of the chain (required)
//   PCBX_JOBBOARD_ADDRESS  the deployed JobBoard contract (required; must have code on that chain)
//   PCBX_CHAIN_ID          optional; the chain's id. Default: read from the node. When set it must match the node.
//   PCBX_CHAIN_UNITS       optional: `native` (1 wei per port unit), `hedera` (tinybars; the relay's weibars on the wire) or
//                          `scaled` (DEMO / ANVIL ONLY: 10^10 wei per unit on the wire and in the contract; it does not model
//                          Hedera's split). Default: by chain id (units.ts), and an unknown chain must say. Refused when it does
//                          not fit the chain: only `hedera` on chain ids 295-298, never `hedera` on a local dev chain (31337).
//   PCBX_CHAIN_START_BLOCK the JobBoard's deployment block: where every event scan (getJob, listJobs, events) starts. REQUIRED
//                          except on a local dev chain (31337), where it defaults to 0; an explicit value is honoured anywhere.
//                          Without it a live chain would be read from genesis: thousands of eth_getLogs pages per call.
//   PCBX_ALLOW_MAINNET     Hedera mainnet (chain 295) is refused unless this is `1` (real HBAR moves there).
//   PCBX_ESCROW_ADDRESS    optional: a PrintEscrow next to the board. Prints are then LOCKED (escrow.ts): the manufacturer verifies the
//                          lock, PrintDone marks it delivered, the client releases (or anyone after the review window).
//   PCBX_RATINGS_ADDRESS   optional: the Ratings contract next to the board (scripts/src/ratings-deploy.ts). When set, the ports
//                          carry `ratings` (read scores, and rate as this actor); it must have code on the chain.
//
// Anything wrong is refused with a ChainConfigError that names the variable (or `key`). Neither the key nor the RPC URL
// (hosted endpoints carry an API key in their path) is ever put into an error message.
import type { Address, JobBoardPort, PaymentsPort, PaymentVerifierPort, RatingsPort } from "@fabswarm/core";
import { createPublicClient, http, isAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { makeClients } from "./clients.ts";
import { ChainError } from "./errors.ts";
import { EvmJobBoard } from "./jobBoard.ts";
import { ChainPayments, ChainPaymentVerifier } from "./payments.ts";
import { ESCROW_VARIABLE, EscrowPayments, EscrowPaymentVerifier, EvmEscrow, escrowBoard } from "./escrow.ts";
import { EvmRatings, RATINGS_VARIABLE } from "./ratings.ts";
import { HEDERA_UNITS, LOCAL_DEV_CHAIN_IDS, SCALED_UNITS, UnitsMismatchError, checkUnitsForChain, unitsByName, type Units } from "./units.ts";

// A setting that is missing or wrong. `variable` is the environment variable, or "key" for the private key.
export class ChainConfigError extends ChainError {
  readonly variable: string;
  readonly problem: string; // what is wrong, without the variable's name (the API words its own error from it)
  constructor(variable: string, problem: string) {
    super("BAD_CONFIG", 400, { message: `${variable}: ${problem}` });
    this.variable = variable;
    this.problem = problem;
  }
}

export const START_BLOCK_VARIABLE = "PCBX_CHAIN_START_BLOCK";
export const ALLOW_MAINNET_VARIABLE = "PCBX_ALLOW_MAINNET";
// Chains where real money moves. Refused unless PCBX_ALLOW_MAINNET=1 (assertNotMainnet).
export const MAINNET_CHAIN_IDS: readonly number[] = Object.freeze([295]); // Hedera mainnet

// The ONE parser of PCBX_CHAIN_START_BLOCK (chainPortsFromEnv and the API's chainSettings): undefined when absent or blank,
// else a non-negative safe integer as a bigint. Anything else is a ChainConfigError naming the variable.
export function parseStartBlock(raw: string | undefined): bigint | undefined {
  const s = raw?.trim();
  if (!s) return undefined;
  if (!/^[0-9]+$/.test(s) || !Number.isSafeInteger(Number(s))) throw new ChainConfigError(START_BLOCK_VARIABLE, "must be an integer >= 0");
  return BigInt(s);
}

// The ONE start-block rule, once the node's chain id is known: an explicit block is honoured on any chain; without one a local
// dev chain (31337) starts at 0 and every other chain is refused (reading a live chain from genesis would take the readers
// hours, and on Hedera the relay caps log queries).
export function resolveStartBlock(chainId: number, configured: bigint | undefined): bigint {
  if (configured !== undefined) return configured;
  if (LOCAL_DEV_CHAIN_IDS.includes(chainId)) return 0n;
  throw new ChainConfigError(START_BLOCK_VARIABLE, `is required on chain ${chainId}: set it to the JobBoard's deployment block (reading from genesis would take the readers hours)`);
}

// The ONE mainnet guard (chainPortsFromEnv, the API's connectChain, scripts/external-check): a mainnet chain id needs
// PCBX_ALLOW_MAINNET=1 in `env`, since the actors' keys would then move real HBAR.
export function assertNotMainnet(chainId: number, env: ChainEnv): void {
  if (!MAINNET_CHAIN_IDS.includes(chainId)) return;
  if (env[ALLOW_MAINNET_VARIABLE]?.trim() === "1") return;
  throw new ChainConfigError(ALLOW_MAINNET_VARIABLE, `is required for chain ${chainId} (Hedera mainnet, where real HBAR moves): set ${ALLOW_MAINNET_VARIABLE}=1 only if you mean to use it`);
}

export interface ChainPorts {
  board: JobBoardPort;
  payments: PaymentsPort;
  paymentVerifier: PaymentVerifierPort;
  network: string; // `chain:<chainId>`: what quotes carry as `network` and the verifier insists on
  asset: "HBAR" | "ETH"; // what quotes carry as `asset`
  units: Units;
  // PCBX_ESCROW_ADDRESS: the print is locked in PrintEscrow (escrow.ts) instead of paid straight to the manufacturer; the
  // board's markDone also marks the lock delivered, and the client releases with escrow.release after PrintDone.
  escrow?: EvmEscrow;
  address: Address; // the actor's address (lower case), derived from the key
  ratings?: RatingsPort; // with PCBX_RATINGS_ADDRESS: the Ratings contract, signed with this actor's key
}

export type ChainEnv = Readonly<Record<string, string | undefined>>;

function required(env: ChainEnv, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new ChainConfigError(name, "is required");
  return v;
}

// Is this process in chain mode? Yes when both PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS are set, no when neither
// is. Exactly one of them is a mistake and is refused (a service silently falling back to the phase-1 HTTP adapters
// would talk to an API that refuses its writes, or worse, to a ledger that is not the one the operator meant).
export function chainModeFromEnv(env: ChainEnv): boolean {
  const rpc = env["PCBX_CHAIN_RPC_URL"]?.trim() ?? "";
  const contract = env["PCBX_JOBBOARD_ADDRESS"]?.trim() ?? "";
  if (!rpc && !contract) return false;
  if (!rpc) throw new ChainConfigError("PCBX_CHAIN_RPC_URL", "is required in chain mode (PCBX_JOBBOARD_ADDRESS is set)");
  if (!contract) throw new ChainConfigError("PCBX_JOBBOARD_ADDRESS", "is required in chain mode (PCBX_CHAIN_RPC_URL is set)");
  return true;
}

export async function chainPortsFromEnv(env: ChainEnv, opts: { key: Hex }): Promise<ChainPorts> {
  const rpcUrl = required(env, "PCBX_CHAIN_RPC_URL");
  const contractAddress = required(env, "PCBX_JOBBOARD_ADDRESS");
  // Validate the key without ever quoting it: a malformed one is the most likely thing to be pasted from a real secret.
  const account = accountFor(opts?.key);
  try {
    new URL(rpcUrl);
  } catch {
    throw new ChainConfigError("PCBX_CHAIN_RPC_URL", "is not a URL");
  }
  if (!isAddress(contractAddress, { strict: false })) throw new ChainConfigError("PCBX_JOBBOARD_ADDRESS", "is not an address (0x followed by 40 hex digits)");
  const wantedId = parseChainId(env["PCBX_CHAIN_ID"]);
  const wantedUnits = parseUnits(env["PCBX_CHAIN_UNITS"]);
  const configuredStart = parseStartBlock(env[START_BLOCK_VARIABLE]);

  const transport = http(rpcUrl);
  const probe = createPublicClient({ transport });
  let chainId: number;
  try {
    chainId = await probe.getChainId();
  } catch {
    throw new ChainConfigError("PCBX_CHAIN_RPC_URL", "the node did not answer eth_chainId");
  }
  if (wantedId !== undefined && wantedId !== chainId) throw new ChainConfigError("PCBX_CHAIN_ID", `is ${wantedId} but the node at PCBX_CHAIN_RPC_URL is chain ${chainId}`);
  assertNotMainnet(chainId, env);
  let units: Units;
  try {
    units = checkUnitsForChain(chainId, wantedUnits);
  } catch (e) {
    if (e instanceof UnitsMismatchError) throw new ChainConfigError("PCBX_CHAIN_UNITS", e.message.replace(/^PCBX_CHAIN_UNITS=/, ""));
    throw new ChainConfigError("PCBX_CHAIN_UNITS", `chain ${chainId} has no default units: set it to native, hedera or scaled (scaled is demo/anvil only)`);
  }
  let code: Hex | undefined;
  try {
    code = await probe.getCode({ address: contractAddress });
  } catch {
    throw new ChainConfigError("PCBX_CHAIN_RPC_URL", "the node did not answer eth_getCode");
  }
  if (!code || code === "0x") throw new ChainConfigError("PCBX_JOBBOARD_ADDRESS", `no contract code at that address on chain ${chainId}`);

  const fromBlock = resolveStartBlock(chainId, configuredStart);
  const ratingsAddress = env[RATINGS_VARIABLE]?.trim();
  if (ratingsAddress) {
    if (!isAddress(ratingsAddress, { strict: false })) throw new ChainConfigError(RATINGS_VARIABLE, "is not an address (0x followed by 40 hex digits)");
    let rcode: Hex | undefined;
    try {
      rcode = await probe.getCode({ address: ratingsAddress });
    } catch {
      throw new ChainConfigError("PCBX_CHAIN_RPC_URL", "the node did not answer eth_getCode");
    }
    if (!rcode || rcode === "0x") throw new ChainConfigError(RATINGS_VARIABLE, `no contract code at that address on chain ${chainId}`);
  }

  const address = account.address.toLowerCase() as Address;
  const network = `chain:${chainId}`;
  const base = { rpcUrl, chainId, transport, units };
  const board = new EvmJobBoard({ ...base, contractAddress: contractAddress.toLowerCase() as Address, accounts: [account], fromBlock });
  const payments = new ChainPayments({ ...base, accounts: [account] });
  const paymentVerifier = new ChainPaymentVerifier({ ...base, network });
  const escrowAt = env[ESCROW_VARIABLE]?.trim();
  let escrow: EvmEscrow | undefined;
  if (escrowAt) {
    if (!isAddress(escrowAt, { strict: false })) throw new ChainConfigError(ESCROW_VARIABLE, "must be the PrintEscrow contract's 0x address");
    let escrowCode: Hex | undefined;
    try {
      escrowCode = await probe.getCode({ address: escrowAt as Hex });
    } catch {
      throw new ChainConfigError("PCBX_CHAIN_RPC_URL", "the node did not answer eth_getCode");
    }
    if (!escrowCode || escrowCode === "0x") throw new ChainConfigError(ESCROW_VARIABLE, `no contract code at that address on chain ${chainId}`);
    escrow = new EvmEscrow({ ...base, accounts: [account], escrow: escrowAt as Address });
  }
  return {
    board: escrow ? escrowBoard(board, escrow) : board,
    payments: escrow ? new EscrowPayments(escrow, payments) : payments,
    paymentVerifier: escrow ? new EscrowPaymentVerifier(escrow, { network, fallback: paymentVerifier }) : paymentVerifier,
    ...(escrow ? { escrow } : {}),
    network,
    // hedera is HBAR; scaled is the demo's stand-in for tinybar amounts (the site and the autopilot say HBAR); native is ETH
    asset: [HEDERA_UNITS, SCALED_UNITS].some((u) => u.rpcPerUnit === units.rpcPerUnit && u.contractPerUnit === units.contractPerUnit) ? "HBAR" : "ETH",
    units,
    address,
    ...(ratingsAddress ? { ratings: new EvmRatings({ clients: makeClients({ rpcUrl, chainId, transport, accounts: [account] }), address: ratingsAddress.toLowerCase() as Address }) } : {}),
  };
}

function accountFor(key: unknown) {
  if (typeof key !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new ChainConfigError("key", "the private key must be 0x followed by 64 hex digits");
  try {
    return privateKeyToAccount(key as Hex);
  } catch {
    // outside the curve's range (all zeros, above the group order); no cause attached, it would carry the key
    throw new ChainConfigError("key", "not a valid private key");
  }
}

function parseChainId(v: string | undefined): number | undefined {
  if (v === undefined || v.trim() === "") return undefined;
  const s = v.trim();
  if (!/^[0-9]+$/.test(s) || !Number.isSafeInteger(Number(s)) || Number(s) <= 0) throw new ChainConfigError("PCBX_CHAIN_ID", "must be a positive integer");
  return Number(s);
}

function parseUnits(v: string | undefined): Units | undefined {
  if (v === undefined || v.trim() === "") return undefined;
  const s = v.trim();
  const u = unitsByName(s);
  if (!u) throw new ChainConfigError("PCBX_CHAIN_UNITS", "must be `native`, `hedera` or `scaled` (scaled is demo/anvil only)");
  return u;
}
