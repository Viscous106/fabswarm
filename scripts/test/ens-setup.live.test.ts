// The ENS setup, simulated against live Sepolia (eth_simulateV1: nothing is signed or sent). Runs only with
// PCBX_ENS_LIVE=1, since it needs the network. It also proves the simulation can fail: a wrong expectation and a missing
// registration must both be reported.
import { createPublicClient, http, keccak256, toHex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { sepolia } from "viem/chains";
import { describe, expect, test } from "vitest";
import seedFile from "../../services/api/registry.seed.json" with { type: "json" };
import { agentsFromEnv, makePlan, ownershipFor, type Setup, simulate } from "../src/ens-setup.ts";

const live = process.env.PCBX_ENS_LIVE === "1";
const client = createPublicClient({ chain: sepolia, transport: http(process.env.PCBX_ENS_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com") });
const env = Object.fromEntries(["MILL", "SIM", "VERIFIER", "D1"].map((id) => [`PCBX_KEY_${id}`, generatePrivateKey()]));
// A fresh root label each run, so the test never depends on (or collides with) a name someone registered.
const setup = (): Setup => ({
  client: client as never, operator: "0x000000000000000000000000000000000000f0b5", root: `fabswarm-test-${Date.now().toString(36)}.eth`,
  agents: agentsFromEnv(env), seed: seedFile.records, secret: keccak256(toHex("test")),
});

describe.skipIf(!live)("ens:setup simulated on live Sepolia", () => {
  test("every transaction succeeds and every record resolves through the Universal Resolver", async () => {
    const s = setup();
    const plan = await makePlan(s);
    expect(plan.checks.length).toBeGreaterThan(20);
    expect(await simulate(client as never, s.operator, plan, () => {})).toEqual([]);
  });

  test("only the mill's own key can change the mill's rate card: not another agent, not the operator", async () => {
    const s = setup();
    const plan = await makePlan(s);
    const own = ownershipFor(plan, s)!;
    expect(own.intruders).toHaveLength(2);
    expect(await simulate(client as never, s.operator, plan, () => {}, own)).toEqual([]);
    // And the check itself works: with the mill's address among the intruders it must report that the write went through.
    const failures = await simulate(client as never, s.operator, plan, () => {}, { ...own, intruders: [own.owner] });
    expect(failures.join(" | ")).toMatch(/could change mill\./);
  });

  test("a wrong value or a wrong address is caught", async () => {
    const s = setup();
    const plan = await makePlan(s);
    const cardKey = `eth.${s.root.split(".")[0]}.pcb.ratecard`; // keys follow the root (eth.fabswarm.* for fabswarm.eth)
    plan.checks.find((c) => c.key === cardKey)!.expect = "tampered";
    plan.checks.find((c) => c.key === null)!.expect = "0x0000000000000000000000000000000000000bad";
    const failures = await simulate(client as never, s.operator, plan, () => {});
    expect(failures).toHaveLength(2);
    expect(failures[0]).toContain(`${cardKey}: resolved`);
  });

  test("without registering the root name nothing resolves", async () => {
    const s = setup();
    const plan = await makePlan(s);
    plan.phases[1] = plan.phases[1].filter((c) => !c.what.startsWith(`register ${s.root}`));
    const failures = await simulate(client as never, s.operator, plan, () => {});
    expect(failures.length).toBeGreaterThan(plan.checks.length / 2);
  });
});
