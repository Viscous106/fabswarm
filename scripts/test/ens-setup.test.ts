// The ENS setup's offline guards: the setup version and the refusal to skip a name that belongs to another agent.
import { describe, expect, test } from "vitest";
import { namesHeldByOthers, setupVersionFromEnv } from "../src/ens-setup.ts";

const SUB = "0x00000000000000000000000000000000000000c1" as const;
const MILL = "0x00000000000000000000000000000000000000b1" as const;
const SIM = "0x00000000000000000000000000000000000000b2" as const;
const OTHER = "0x00000000000000000000000000000000000000d9" as const;

describe("setupVersionFromEnv", () => {
  test("defaults to 1; takes a positive integer", () => {
    expect(setupVersionFromEnv({})).toBe(1);
    expect(setupVersionFromEnv({ PCBX_ENS_SETUP_VERSION: " " })).toBe(1);
    expect(setupVersionFromEnv({ PCBX_ENS_SETUP_VERSION: "2" })).toBe(2);
  });
  test("refuses anything else instead of guessing", () => {
    for (const v of ["0", "-1", "1.5", "two", "01", "9999999"]) expect(() => setupVersionFromEnv({ PCBX_ENS_SETUP_VERSION: v }), v).toThrow(/positive integer/);
  });
});

describe("namesHeldByOthers", () => {
  // A subregistry with mill owned by MILL and sim owned by OTHER (token ids are just the label's index here).
  const owners: Record<string, `0x${string}`> = { mill: MILL, sim: OTHER };
  const labels = Object.keys(owners);
  const client = {
    readContract: async (c: { address: string; functionName: string; args: unknown[] }) => {
      expect(c.address).toBe(SUB);
      if (c.functionName === "findTokenId") return BigInt(labels.indexOf(c.args[0] as string));
      if (c.functionName === "getOwner") return owners[labels[Number(c.args[0])]!];
      throw new Error(`unexpected ${c.functionName}`);
    },
  };

  test("reports a name that belongs to someone else than the agent to publish, case-insensitively", async () => {
    const agents = [{ id: "mill", address: MILL.toUpperCase().replace("0X", "0x") as `0x${string}`, payee: true }, { id: "sim", address: SIM, payee: true }];
    expect(await namesHeldByOthers(client as never, SUB, agents)).toEqual([{ id: "sim", owner: OTHER, wanted: SIM }]);
  });

  test("nothing to report when every existing name already belongs to its agent", async () => {
    expect(await namesHeldByOthers(client as never, SUB, [{ id: "mill", address: MILL, payee: true }])).toEqual([]);
  });
});
