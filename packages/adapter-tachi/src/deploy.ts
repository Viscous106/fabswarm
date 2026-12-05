// Deploys FabSwarm on Tachi signet from the funder key and sets every agent up to act on its own.
//
// Order (each step is one Tachi transaction, recorded in the deployment file as soon as it commits, so a run that stops
// part-way resumes where it stopped instead of deploying twice):
//   token          FabToken (tFAB); the SAME transaction pays each agent its gas money as a VTXO output
//   views          JobBoardTokenViews (the board's reads, print events and postJobWithPermit2)
//   permit2        only with plan.permit2 = "deploy": the vendored Permit2 SignatureTransfer (Tachi has no canonical one)
//   board          JobBoardToken(verifier, token, views, permit2); permit2 is address(0) unless the plan names or deploys
//                  one, and then postJobWithPermit2 is disabled
//   wallet:<id>    an AgentWallet per paying agent: the owner (funder) sets caps and payees, the agent only signs
//   payee:<id>:<p> the sellers each wallet may pay: client -> mill and verifier; designers -> verifier. The SIMULATED
//                  manufacturer is deliberately NOT a payee, so paying it is refused on-chain (the spending-control demo)
//   mint:<to>      tFAB for the client (bounties) and for each wallet (x402 payments)
//   approve:client the client lets the board pull bounties
// Nothing here is simulated: every address comes from a committed receipt and every step is checked on chain.
import { encodeDeployData, encodeFunctionData, maxUint256, zeroAddress, type Hex } from "viem";
import { agentWalletAbi, agentWalletBytecode, fabTokenAbi, fabTokenBytecode, jobBoardTokenAbi, jobBoardTokenBytecode, jobBoardTokenViewsAbi, jobBoardTokenViewsBytecode, signatureTransferAbi, signatureTransferBytecode } from "./artifacts.ts";
import { AGENTS, loadDeployment, saveDeployment, type AgentId, type TachiDeployment, type WalletDeployment } from "./deployment.ts";
import { tachiAccount } from "./keys.ts";
import { SIGNET_EXPLORER, TachiRpc, with0x, explorerTx } from "./rpc.ts";
import { TachiSender } from "./sender.ts";
import { TACHI_CHAIN_ID } from "./transport.ts";

export const TFAB = 100_000_000n; // 1 tFAB in base units (8 decimals)

export interface DeployPlan {
  gasSatsPerAgent: bigint; // VTXO each agent receives for its own gas
  clientTokens: bigint; // tFAB minted to the client for bounties
  wallets: Partial<Record<AgentId, { payees: AgentId[]; perPayment: bigint; daily: bigint; mint: bigint }>>;
  // The board's Permit2 for postJobWithPermit2: "deploy" deploys the vendored SignatureTransfer first, an address uses
  // an existing one, unset leaves the board without (address(0): the approve path only, as before).
  permit2?: "deploy" | Hex;
}

export const DEFAULT_PLAN: DeployPlan = {
  gasSatsPerAgent: 4_000n, // a call reserves at most 1,000 sats (1M gas at 1 msat/gas) and typically uses 100-400; the faucet gives 50,000 sats a day
  clientTokens: 10_000n * TFAB,
  wallets: {
    client: { payees: ["mill", "verifier"], perPayment: 200n * TFAB, daily: 1_000n * TFAB, mint: 2_000n * TFAB },
    d1: { payees: ["verifier"], perPayment: 20n * TFAB, daily: 100n * TFAB, mint: 200n * TFAB },
    d2: { payees: ["verifier"], perPayment: 20n * TFAB, daily: 100n * TFAB, mint: 200n * TFAB },
    d3: { payees: ["verifier"], perPayment: 20n * TFAB, daily: 100n * TFAB, mint: 200n * TFAB },
  },
};

export interface DeployOptions {
  rpc: TachiRpc;
  funderKey: string;
  agentKeys: Record<AgentId, string>;
  plan?: DeployPlan;
  file?: string;
  onStep?: (message: string) => void;
}

export async function deployTachi(o: DeployOptions): Promise<TachiDeployment> {
  const plan = o.plan ?? DEFAULT_PLAN;
  const log = o.onStep ?? (() => {});
  const funder = tachiAccount(o.funderKey);
  const agents = Object.fromEntries(AGENTS.map((id) => [id, tachiAccount(o.agentKeys[id])])) as Record<AgentId, ReturnType<typeof tachiAccount>>;
  const sender = new TachiSender({ rpc: o.rpc, keys: [o.funderKey, ...AGENTS.map((id) => o.agentKeys[id])] });

  let d = loadDeployment(o.file);
  if (d?.complete) throw new Error(`already deployed (board ${d.board}); move the deployment file away to deploy again`);
  if (d && d.funder !== funder.address) throw new Error(`the part-way deployment was started by ${d.funder}, not this funder`);
  for (const id of AGENTS) if (d && d.agents[id] !== agents[id].address) throw new Error(`the part-way deployment used another ${id} key`);
  if (!d) {
    d = {
      network: "tachi-signet", chainId: TACHI_CHAIN_ID, rpc: o.rpc.baseUrl, explorer: SIGNET_EXPLORER, startHeight: await o.rpc.height(),
      funder: funder.address, token: "", views: "", board: "",
      agents: Object.fromEntries(AGENTS.map((id) => [id, agents[id].address])) as Record<AgentId, string>,
      wallets: {}, txs: {}, complete: false,
    };
    saveDeployment(d, o.file);
  }
  const dep = d;

  // One step: skipped when already recorded; otherwise sent, waited for, recorded.
  const step = async (name: string, from: string, req: { to?: string; data: Hex; outputs?: { owner: Uint8Array; amount: bigint }[] }) => {
    if (dep.txs[name]) return null;
    const { hash, receipt } = await sender.send({ from, ...req });
    dep.txs[name] = hash;
    saveDeployment(dep, o.file);
    log(`${name}: ${explorerTx(hash)} (gas ${receipt.gas_used})`);
    return receipt;
  };
  const deployed = async (name: string, data: Hex, outputs?: { owner: Uint8Array; amount: bigint }[]) => {
    const r = await step(name, funder.address, { data, outputs });
    if (!r) return null;
    if (!r.contract_address) throw new Error(`${name}: the receipt has no contract address`);
    const at = with0x(r.contract_address);
    if ((await o.rpc.code(at)) === "0x") throw new Error(`${name}: no code at ${at} after a successful deploy`);
    return at;
  };

  const needSats = plan.gasSatsPerAgent * BigInt(AGENTS.length) + 10_000n + (plan.permit2 === "deploy" ? 1_000n : 0n); // the agents' gas plus ~17 funder transactions (and Permit2)
  const have = await sender.balanceSats(funder.address);
  if (!dep.txs.token && have < needSats) throw new Error(`the funder has ${have} sats on Tachi; deploying needs about ${needSats} (run \`deposit\` first)`);

  const token = await deployed("token", encodeDeployData({ abi: fabTokenAbi, bytecode: fabTokenBytecode }), AGENTS.map((id) => ({ owner: agents[id].xOnly, amount: plan.gasSatsPerAgent })));
  if (token) dep.token = token;
  const views = await deployed("views", encodeDeployData({ abi: jobBoardTokenViewsAbi, bytecode: jobBoardTokenViewsBytecode }));
  if (views) dep.views = views;
  if (plan.permit2 === "deploy") {
    const p2 = await deployed("permit2", encodeDeployData({ abi: signatureTransferAbi, bytecode: signatureTransferBytecode }));
    if (p2) dep.permit2 = p2;
  } else if (plan.permit2 && !dep.txs.board) dep.permit2 = plan.permit2.toLowerCase();
  const board = await deployed("board", encodeDeployData({ abi: jobBoardTokenAbi, bytecode: jobBoardTokenBytecode, args: [agents.verifier.address, dep.token as Hex, dep.views as Hex, (dep.permit2 ?? zeroAddress) as Hex] }));
  if (board) dep.board = board;
  saveDeployment(dep, o.file);

  for (const [id, w] of Object.entries(plan.wallets) as [AgentId, NonNullable<DeployPlan["wallets"][AgentId]>][]) {
    const at = await deployed(`wallet:${id}`, encodeDeployData({ abi: agentWalletAbi, bytecode: agentWalletBytecode, args: [funder.address, agents[id].address, dep.token as Hex, w.perPayment, w.daily] }));
    if (at) {
      dep.wallets[id] = { address: at, agent: agents[id].address, payees: w.payees.map((p) => agents[p].address), perPayment: String(w.perPayment), daily: String(w.daily) } satisfies WalletDeployment;
      saveDeployment(dep, o.file);
    }
    const wallet = dep.wallets[id]!.address as Hex;
    for (const p of w.payees) await step(`payee:${id}:${p}`, funder.address, { to: wallet, data: encodeFunctionData({ abi: agentWalletAbi, functionName: "setPayee", args: [agents[p].address, true] }) });
    await step(`mint:wallet:${id}`, funder.address, { to: dep.token, data: encodeFunctionData({ abi: fabTokenAbi, functionName: "mint", args: [wallet, w.mint] }) });
  }
  await step("mint:client", funder.address, { to: dep.token, data: encodeFunctionData({ abi: fabTokenAbi, functionName: "mint", args: [agents.client.address, plan.clientTokens] }) });
  await step("approve:client", agents.client.address, { to: dep.token, data: encodeFunctionData({ abi: fabTokenAbi, functionName: "approve", args: [dep.board as Hex, maxUint256] }) });

  dep.complete = true;
  saveDeployment(dep, o.file);
  return dep;
}

// Simulates every contract deploy on the live SatVM (nothing is sent, no funds needed) and returns the gas each uses,
// so a contract that grew past Tachi's 1,000,000 gas cap is caught before the funder spends anything.
export async function simulateDeploys(rpc: TachiRpc, from: string): Promise<Record<string, number>> {
  const any = "0x000000000000000000000000000000000000dEaD" as Hex;
  const inits: Record<string, Hex> = {
    FabToken: encodeDeployData({ abi: fabTokenAbi, bytecode: fabTokenBytecode }),
    JobBoardTokenViews: encodeDeployData({ abi: jobBoardTokenViewsAbi, bytecode: jobBoardTokenViewsBytecode }),
    JobBoardToken: encodeDeployData({ abi: jobBoardTokenAbi, bytecode: jobBoardTokenBytecode, args: [any, any, any, any] }),
    SignatureTransfer: encodeDeployData({ abi: signatureTransferAbi, bytecode: signatureTransferBytecode }), // Permit2, for plan.permit2 = "deploy"
    AgentWallet: encodeDeployData({ abi: agentWalletAbi, bytecode: agentWalletBytecode, args: [from as Hex, any, any, TFAB, 10n * TFAB] }),
  };
  const out: Record<string, number> = {};
  for (const [name, data] of Object.entries(inits)) {
    const r = await rpc.call({ from, data });
    if (r.status !== 1) throw new Error(`${name}: the SatVM refuses the deploy${r.error ? ` (${r.error})` : ""}`);
    out[name] = r.gas_used;
  }
  return out;
}
