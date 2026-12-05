// Deploys PrintEscrow next to the chain-mode JobBoard (Hedera testnet, anvil). The escrowed print payment is then on for
// every service started with PCBX_ESCROW_ADDRESS (adapter-evm escrow.ts).
//
//   ( set -a; . ./.env.hedera; set +a; node --env-file=.env.local scripts/src/escrow-deploy.ts )
//
// Env: PCBX_CHAIN_RPC_URL, PCBX_JOBBOARD_ADDRESS (the board the escrow reads jobs and the arbiter from), and the signer's
// key in the variable ESCROW_DEPLOYER_KEY_VAR names (default PCBX_KEY_CLIENT; any funded key works, it gets no role).
// Mainnet is refused unless PCBX_ALLOW_MAINNET=1. Prints PCBX_ESCROW_ADDRESS and the deploy block; never prints the key.
import { assertNotMainnet, chainFor, printEscrowAbi, printEscrowDeployData } from "@fabswarm/adapter-evm";
import { createPublicClient, createWalletClient, http, isAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export async function deployEscrow(o: { rpcUrl: string; board: Address; key: Hex; env?: Record<string, string | undefined> }): Promise<{ address: Address; block: bigint; txHash: Hex; chainId: number }> {
  const probe = createPublicClient({ transport: http(o.rpcUrl) });
  const chainId = await probe.getChainId();
  assertNotMainnet(chainId, o.env ?? {});
  const chain = chainFor(chainId, o.rpcUrl);
  const pub = createPublicClient({ chain, transport: http(o.rpcUrl) });
  const code = await pub.getCode({ address: o.board });
  if (!code || code === "0x") throw new Error(`no JobBoard code at ${o.board} on chain ${chainId}`);
  const account = privateKeyToAccount(o.key);
  const wallet = createWalletClient({ chain, transport: http(o.rpcUrl), account });
  const txHash = await wallet.sendTransaction({ data: printEscrowDeployData(o.board), chain });
  const r = await pub.waitForTransactionReceipt({ hash: txHash });
  if (r.status !== "success" || !r.contractAddress) throw new Error(`the PrintEscrow deployment ${txHash} failed`);
  const address = r.contractAddress.toLowerCase() as Address;
  const linked = (await pub.readContract({ address, abi: printEscrowAbi, functionName: "board" })) as Address;
  if (linked.toLowerCase() !== o.board.toLowerCase()) throw new Error(`the escrow at ${address} points at ${linked}, not ${o.board}`);
  return { address, block: r.blockNumber, txHash, chainId };
}

if (import.meta.main) {
  const env = process.env;
  try {
    const rpcUrl = env.PCBX_CHAIN_RPC_URL?.trim();
    const board = env.PCBX_JOBBOARD_ADDRESS?.trim();
    const keyVar = env.ESCROW_DEPLOYER_KEY_VAR?.trim() || "PCBX_KEY_CLIENT";
    const key = env[keyVar]?.trim();
    if (!rpcUrl || !board || !isAddress(board)) throw new Error("set PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS (load .env.hedera in a subshell)");
    if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${keyVar} must hold a 0x + 64 hex key (run with node --env-file=.env.local)`);
    const r = await deployEscrow({ rpcUrl, board: board as Address, key: key as Hex, env });
    console.log(`PCBX_ESCROW_ADDRESS=${r.address}`);
    console.log(`deployed in block ${r.block} on chain ${r.chainId}: ${r.chainId === 296 ? `https://hashscan.io/testnet/transaction/${r.txHash}` : r.txHash}`);
  } catch (e) {
    console.error(`escrow-deploy: ${(e as Error).message}`);
    process.exit(1);
  }
}
