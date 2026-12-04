// The conformance suite against EvmJobBoard on a local anvil, with the phase-1 addresses (anvil impersonates
// them, so the node signs) and a non-trivial unit scale: one port unit = 10^10 wei both in the transaction
// value and inside the contract, so a missing conversion in either direction fails the balance checks.
import type { Address } from "@fabswarm/core";
import { afterAll, beforeAll } from "vitest";
import { EvmJobBoard } from "../src/jobBoard.ts";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "../src/testing.ts";
import { privateKeyToAccount } from "viem/accounts";
import { ACTORS, boardConformance, VERIFIER, ZERO, type BoardHarness } from "./boardConformance.ts";

const UNITS = { rpcPerUnit: 10n ** 10n, contractPerUnit: 10n ** 10n };
const GAS_MONEY = 10n ** 20n; // 100 ETH for actors who only pay gas

let anvil: Anvil;
beforeAll(async () => {
  anvil = await startAnvil();
  const c = testClients(anvil.rpcUrl);
  await c.test.setBlockTimestampInterval({ interval: 1 }); // each block exactly one second after the last
  for (const a of [...ACTORS, ZERO]) await c.test.impersonateAccount({ address: a });
});
afterAll(async () => anvil?.stop());

boardConformance("EvmJobBoard (anvil)", async (opts = {}) => {
  const c = testClients(anvil.rpcUrl);
  const deployer = privateKeyToAccount(ANVIL_KEYS[0]!);
  const { address, blockNumber } = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer, verifier: opts.verifier ?? VERIFIER });
  for (const a of [...ACTORS, ZERO]) await c.test.setBalance({ address: a, value: GAS_MONEY });
  const board = new EvmJobBoard({
    rpcUrl: anvil.rpcUrl,
    chainId: ANVIL_CHAIN_ID,
    contractAddress: address,
    fromBlock: blockNumber,
    accounts: [...ACTORS, ZERO], // node-managed (impersonated) accounts: eth_sendTransaction
    units: UNITS,
  });
  const latest = async () => (await c.public.getBlock({ blockTag: "latest" })).timestamp;
  const t0 = Number(await latest());
  const start = await c.public.getBlockNumber();

  // Fees: gasUsed * effectiveGasPrice of every transaction this address sent since the harness was made.
  const fees = async (who: Address) => {
    let sum = 0n;
    const head = await c.public.getBlockNumber();
    for (let n = start + 1n; n <= head; n++) {
      const b = await c.public.getBlock({ blockNumber: n, includeTransactions: true });
      for (const tx of b.transactions) {
        if (tx.from.toLowerCase() !== who.toLowerCase()) continue;
        const r = await c.public.getTransactionReceipt({ hash: tx.hash });
        sum += r.gasUsed * r.effectiveGasPrice;
      }
    }
    return sum;
  };

  const h: BoardHarness = {
    kind: "chain",
    board,
    t0,
    unit: UNITS.rpcPerUnit,
    setTime: async (t) => {
      await c.test.setNextBlockTimestamp({ timestamp: BigInt(t) });
      await c.test.mine({ blocks: 1 });
    },
    fund: async (a, units) => c.test.setBalance({ address: a, value: BigInt(units) * UNITS.rpcPerUnit }),
    balance: async (a) => c.public.getBalance({ address: a }),
    // Each harness deploys a fresh contract holding only this job, so its balance is this job's escrow.
    escrow: async (jobId) => {
      const n = (await board.listJobs()).length;
      if (n !== 1 || jobId !== 1) throw new Error("escrow(): the harness contract must hold exactly job 1");
      return c.public.getBalance({ address });
    },
    fees,
  };
  return h;
});
