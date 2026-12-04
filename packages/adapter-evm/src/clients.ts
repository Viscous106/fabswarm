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
  };
}
