// The ENS registry for the chain e2e (issue #12): an anvil FORK of Sepolia, where the real ENSv2 contracts and the real
// fabswarm.eth live, set up for this test's own agents with the same plan `pnpm ens:setup -- --send` sends.
//
// The live fabswarm.eth already points at resolvers owned by the live demo's keys, which a test does not have, and the
// resolver addresses follow from (operator, salt), so the live operator cannot deploy a second set. On the fork, the
// owner (impersonated: a fork needs no key) therefore hands the name to a fresh test operator, which then ADOPTS it
// exactly as the live run did: deploy the subregistry and the resolvers, point fabswarm.eth at them, register one
// subname per agent, each agent the only role holder on its own resolver. Nothing is sent to the real Sepolia.
//
// Needs Foundry and a Sepolia RPC (PCBX_ENS_RPC_URL, default a public endpoint): set PCBX_E2E_ENS=1 to run it.
import { ANVIL_CHAIN_ID, startAnvil, testClients, type Anvil } from "@fabswarm/adapter-evm/testing";
import { buildPlan, DEFAULT_SEPOLIA_RPC, EnsRegistry, ensRecords, ONE_YEAR_S, SEPOLIA, setupAbi, viemReader, type Agent, type Plan } from "@fabswarm/adapter-ens";
import type { Hex } from "@fabswarm/core";
import { preparePublish } from "@fabswarm/scripts/ens-publish";
import { rootState } from "@fabswarm/scripts/ens-setup";
import type { Actor } from "@fabswarm/scripts/keys";
import { parseAbi, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

export const ENS_ROOT = "fabswarm.eth";
const ETH = 10n ** 18n;
const erc1155 = parseAbi(["function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes data)"]);

export interface EnsFork {
  anvil: Anvil;
  registry: EnsRegistry;
  plan: Plan;
  fromBlock: bigint;
  // An agent changes one of its own records, signed with its own key, through the same code as `pnpm ens:publish`.
  publish(actor: Actor, key: string, value: string): Promise<{ block: number }>;
  stop(): Promise<void>;
}

export async function ensFork(o: { actors: Actor[]; seed: { name: string; key: string; value: string }[] }): Promise<EnsFork> {
  const anvil = await startAnvil(["--fork-url", process.env.PCBX_ENS_RPC_URL ?? DEFAULT_SEPOLIA_RPC]);
  try {
    const c = testClients(anvil.rpcUrl);
    const client = c.public as unknown as PublicClient;
    const chain = { id: ANVIL_CHAIN_ID, name: "sepolia-fork", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [anvil.rpcUrl] } } };
    const sendFrom = async (account: Hex | ReturnType<typeof privateKeyToAccount>, to: Hex, data: Hex, what: string) => {
      const hash = await c.wallet.sendTransaction({ account, to, data, chain } as never);
      const r = await c.public.waitForTransactionReceipt({ hash });
      if (r.status !== "success") throw new Error(`ENS fork: "${what}" reverted (${hash})`);
      return r;
    };

    // ---- hand fabswarm.eth from its real owner to a fresh, plain test operator
    const live = await rootState(client, ENS_ROOT);
    if (!live.owner) throw new Error(`${ENS_ROOT} is not registered on the forked Sepolia`);
    const operator = privateKeyToAccount(generatePrivateKey());
    await c.test.setBalance({ address: operator.address, value: 10n * ETH });
    await c.test.setBalance({ address: live.owner, value: ETH });
    await c.test.impersonateAccount({ address: live.owner });
    const transfer = await c.wallet.writeContract({
      account: live.owner, chain, address: SEPOLIA.ETHRegistry, abi: erc1155, functionName: "safeTransferFrom", args: [live.owner, operator.address, live.tokenId, 1n, "0x"],
    } as never);
    if ((await c.public.waitForTransactionReceipt({ hash: transfer })).status !== "success") throw new Error(`ENS fork: moving ${ENS_ROOT} to the test operator reverted`);
    await c.test.stopImpersonatingAccount({ address: live.owner });
    const state = await rootState(client, ENS_ROOT);
    if (state.owner?.toLowerCase() !== operator.address.toLowerCase()) throw new Error(`ENS fork: ${ENS_ROOT} did not move to the test operator (owner ${state.owner})`);

    // ---- the setup plan, built and sent by the same code as `pnpm ens:setup -- --send` (adopting the name)
    const agents: Agent[] = o.actors.filter((a) => a.id !== "client").map((a) => ({ id: a.id, address: a.address, payee: ["mill", "sim", "verifier"].includes(a.id) }));
    const records = ensRecords({ seed: o.seed, agents, appRoot: ENS_ROOT });
    const now = (await c.public.getBlock()).timestamp;
    const plan = await buildPlan({
      operator: operator.address, records, secret: `0x${"11".repeat(32)}`, price: 0n, expiry: now + ONE_YEAR_S,
      predict: (salt) => c.public.readContract({ address: SEPOLIA.VerifiableFactory, abi: setupAbi.factory, functionName: "predictProxyAddress", args: [operator.address, salt] }) as Promise<Hex>,
      adopt: { tokenId: state.tokenId, subregistry: state.subregistry, resolver: state.resolver },
    });
    const fromBlock = (await c.public.getBlockNumber()) + 1n;
    for (const call of [...plan.phases[0], ...plan.phases[1]]) await sendFrom(operator, call.to, call.data, call.what);

    const registry = new EnsRegistry({ reader: viemReader({ client: client as never }), fromBlock });
    return {
      anvil, registry, plan, fromBlock,
      async publish(actor, key, value) {
        await c.test.setBalance({ address: actor.address, value: ETH });
        const p = await preparePublish({ client, agent: actor.id, from: actor.address, root: ENS_ROOT, key, value });
        const r = await sendFrom(privateKeyToAccount(actor.key), p.resolver, p.data, `${actor.id} sets ${key}`);
        return { block: Number(r.blockNumber) };
      },
      stop: () => anvil.stop(),
    };
  } catch (e) {
    await anvil.stop();
    throw e;
  }
}
