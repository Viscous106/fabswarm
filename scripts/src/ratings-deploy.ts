// Deploy the Ratings contract (contracts/src/Ratings.sol) NEXT TO a chain-mode JobBoard: it only reads board.getJob, so the
// board, its ABI and its deployment stay as they are. Prints what the stack needs, one per line:
//   PCBX_RATINGS_ADDRESS=0x...
//   PCBX_RATINGS_DEPLOY_BLOCK=<block>
// and an explorer link (HashScan on Hedera testnet). Refuses mainnet (assertNotMainnet: PCBX_ALLOW_MAINNET) and a board address
// with no code. The deploy is estimated first, so a deploy the node would refuse costs nothing.
//
// Env (chain settings in the SHELL, as for `make demo-external`; the key from the keys file):
//   PCBX_CHAIN_RPC_URL, PCBX_JOBBOARD_ADDRESS   required
//   RATINGS_DEPLOYER_KEY_VAR                    the NAME of the variable holding the deployer's key (default PCBX_KEY_CLIENT).
//                                               The key itself is never printed, logged or put in an error.
//   node --env-file=.env.local scripts/src/ratings-deploy.ts
import { assertNotMainnet, makeClients, ratingsAbi, ratingsDeployData } from "@fabswarm/adapter-evm";
import type { Address, Hex } from "@fabswarm/core";
import { createPublicClient, http, isAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const DEFAULT_KEY_VAR = "PCBX_KEY_CLIENT";

export interface RatingsDeployment {
  address: Address;
  block: bigint;
  txHash: Hex;
  chainId: number;
  deployer: Address;
}

export function explorerLinks(chainId: number, txHash: string, address: string): { tx: string; contract: string } | null {
  const net = chainId === 296 ? "testnet" : chainId === 297 ? "previewnet" : null;
  if (!net) return null;
  return { tx: `https://hashscan.io/${net}/transaction/${txHash}`, contract: `https://hashscan.io/${net}/contract/${address}` };
}

export async function deployRatings(env: Readonly<Record<string, string | undefined>>, log: (line: string) => void = console.error): Promise<RatingsDeployment> {
  const rpcUrl = env.PCBX_CHAIN_RPC_URL?.trim();
  const board = env.PCBX_JOBBOARD_ADDRESS?.trim();
  if (!rpcUrl) throw new Error("PCBX_CHAIN_RPC_URL is required (the chain the board lives on)");
  if (!board || !isAddress(board, { strict: false })) throw new Error("PCBX_JOBBOARD_ADDRESS is required: the JobBoard the ratings read (0x followed by 40 hex digits)");
  const keyVar = env.RATINGS_DEPLOYER_KEY_VAR?.trim() || DEFAULT_KEY_VAR;
  const key = env[keyVar]?.trim();
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${keyVar} must hold the deployer's 0x-prefixed 32-byte private key (load the keys file with --env-file)`);
  let account;
  try {
    account = privateKeyToAccount(key as Hex);
  } catch {
    throw new Error(`${keyVar} is not a valid private key`); // no cause: it would carry the key
  }

  const probe = createPublicClient({ transport: http(rpcUrl) });
  const chainId = await probe.getChainId().catch(() => {
    throw new Error("the node at PCBX_CHAIN_RPC_URL did not answer eth_chainId");
  });
  assertNotMainnet(chainId, env);
  const code = await probe.getCode({ address: board as Address });
  if (!code || code === "0x") throw new Error(`no contract code at PCBX_JOBBOARD_ADDRESS ${board} on chain ${chainId}`);

  const c = makeClients({ rpcUrl, chainId, accounts: [account], pollingInterval: chainId === 31337 ? 200 : 2000 });
  const deployer = account.address.toLowerCase() as Address;
  const data = ratingsDeployData(board as Address);
  log(`deploying Ratings next to JobBoard ${board.toLowerCase()} on chain ${chainId}, signed by ${deployer} (${keyVar})`);
  const gas = await c.public.estimateGas({ account, data }); // a refused deploy fails here, before anything is spent
  const txHash = await c.wallet.sendTransaction({ account, data, gas: (gas * 12n) / 10n, chain: c.chain });
  log(`sent ${txHash}; waiting for the receipt`);
  const r = await c.public.waitForTransactionReceipt({ hash: txHash, timeout: 180_000 });
  if (r.status !== "success" || !r.contractAddress) throw new Error(`the deploy ${txHash} reverted`);
  const address = r.contractAddress.toLowerCase() as Address;
  const reads = (await c.public.readContract({ address, abi: ratingsAbi, functionName: "board" })) as Address;
  if (reads.toLowerCase() !== board.toLowerCase()) throw new Error(`the new Ratings at ${address} reads board ${reads}, not ${board}`);
  return { address, block: r.blockNumber, txHash, chainId, deployer };
}

if (import.meta.main) {
  deployRatings(process.env)
    .then((d) => {
      console.log(`PCBX_RATINGS_ADDRESS=${d.address}`);
      console.log(`PCBX_RATINGS_DEPLOY_BLOCK=${d.block}`);
      const links = explorerLinks(d.chainId, d.txHash, d.address);
      console.error(`deploy tx ${d.txHash}${links ? `\n  ${links.tx}\n  ${links.contract}` : ""}`);
    })
    .catch((e: Error) => {
      console.error(`ratings-deploy stopped: ${e.message}`);
      process.exit(1);
    });
}
