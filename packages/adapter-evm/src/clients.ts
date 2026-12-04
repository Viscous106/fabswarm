// viem clients and signer selection shared by the board and the payment adapters.
//
// Signers: each port call names its actor (client, designer, verifier, caller, manufacturer, payer); the adapter
// sends the transaction as that actor, so it must hold that actor's key. `accounts` lists them:
//   - a viem Account (e.g. privateKeyToAccount(key)): signed here, sent with eth_sendRawTransaction (production);
//   - an Address: a node-managed account, sent with eth_sendTransaction (anvil's unlocked/impersonated accounts).
// Keys are only ever held in memory; nothing here logs or writes them.
import { createPublicClient, createWalletClient, defineChain, http, type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ChainError } from "./errors.ts";

export interface ChainConfig {
  rpcUrl: string;
  chainId: number;
  accounts?: (Account | Address)[];
  privateKey?: Hex; // shorthand for accounts: [privateKeyToAccount(privateKey)]
  transport?: Transport; // defaults to http(rpcUrl)
  pollingInterval?: number; // ms between receipt polls (viem's default is 4000)
}

export function chainFor(chainId: number, rpcUrl: string): Chain {
  const hedera = chainId >= 295 && chainId <= 298;
  return defineChain({
    id: chainId,
    name: hedera ? `hedera-${chainId}` : `evm-${chainId}`,
    // On Hedera's JSON-RPC relay the native value is shown in weibars (18 decimals).
    nativeCurrency: hedera ? { name: "HBAR", symbol: "HBAR", decimals: 18 } : { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

export interface Clients {
  chain: Chain;
  public: PublicClient;
  wallet: WalletClient;
  signer(actor: Address): Account | Address; // throws NO_SIGNER
  // Runs fn (send a transaction and wait for its receipt) while no other transaction of `actor` on this chain is in
  // flight in this process, whichever adapter instance sends it. See oneAtATime.
  serial<T>(actor: Address, fn: () => Promise<T>): Promise<T>;
}

// One transaction at a time per (chain, signer), across every adapter instance in this process.
// A locally signed transaction takes its nonce from eth_getTransactionCount("pending"). Two sends from the same key at
// the same moment (the kit runs MCP tool calls in parallel; the verifier scores several designers at once; a board and
// a payments adapter share the actor's key) read the same count, and the node refuses one as "nonce too low", which
// surfaces as RPC_ERROR: for a payment, "maybe paid". Holding the queue until the receipt (not just the broadcast) also
// covers nodes whose pending count lags until consensus (Hedera's relay has no mempool). Other processes using the same
// key are not covered: give each running agent its own key.
const inFlight = new Map<string, Promise<void>>();

export async function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = inFlight.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const tail = prev.then(() => gate); // never rejects: every link is a gate that only resolves
  inFlight.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (inFlight.get(key) === tail) inFlight.delete(key);
  }
}

export function makeClients(cfg: ChainConfig): Clients {
  const chain = chainFor(cfg.chainId, cfg.rpcUrl);
  const transport = cfg.transport ?? http(cfg.rpcUrl);
  const all: (Account | Address)[] = [...(cfg.accounts ?? []), ...(cfg.privateKey ? [privateKeyToAccount(cfg.privateKey)] : [])];
  const byAddress = new Map<string, Account | Address>();
  for (const a of all) byAddress.set((typeof a === "string" ? a : a.address).toLowerCase(), a);
  return {
    chain,
    // cacheTime 0: viem otherwise caches eth_blockNumber for 4 s, which hides new blocks from log scans and confirmation counts.
    public: createPublicClient({ chain, transport, cacheTime: 0, ...(cfg.pollingInterval ? { pollingInterval: cfg.pollingInterval } : {}) }) as PublicClient,
    wallet: createWalletClient({ chain, transport }),
    signer(actor) {
      const s = byAddress.get(String(actor).toLowerCase());
      if (!s) throw new ChainError("NO_SIGNER", 400, { message: `no key configured for ${actor}` });
      return s;
    },
    serial: (actor, fn) => oneAtATime(`${cfg.chainId}:${String(actor).toLowerCase()}`, fn),
  };
}
