// Reads live Sepolia through a public RPC. Runs only with PCBX_ENS_LIVE=1 (optionally PCBX_ENS_RPC_URL): it depends on
// the network and on other people's names, so it is not part of the default test run.
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";
import { describe, expect, test } from "vitest";
import { EnsRegistry, viemReader } from "../src/index.ts";

const live = process.env.PCBX_ENS_LIVE === "1";
const client = createPublicClient({ chain: sepolia, transport: http(process.env.PCBX_ENS_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com") });

describe.skipIf(!live)("EnsRegistry on live Sepolia (ENSv2)", () => {
  // gaprep11c9.eth set hcs-topic twice: "0.0.pending" in block 12218638, then "0.0.11624991" in block 12218684.
  const reg = new EnsRegistry({ reader: viemReader({ client }), fromBlock: 12_218_000n });

  test("getText reads the current value through the Universal Resolver", async () => {
    expect(await reg.getText("gaprep11c9.eth", "hcs-topic")).toBe("0.0.11624991");
    expect(await reg.getText("gaprep11c9.eth", "no-such-key-here")).toBeNull();
  });

  test("textHistory and currentBlock come from the resolver's TextUpdated logs", async () => {
    expect(await reg.textHistory("gaprep11c9.eth", "hcs-topic")).toEqual([
      { block: 12218638, value: "0.0.pending" },
      { block: 12218684, value: "0.0.11624991" },
    ]);
    expect(await reg.currentBlock("gaprep11c9.eth", "hcs-topic")).toBe(12218684);
  });

  test("getAddress reads the addr record", async () => {
    expect(await reg.getAddress("gaprep11c9.eth")).toBe("0x978aefc52948a52b16a0858d7adf8933489c5558");
  });

  test("a name with no resolver has no records and no history", async () => {
    const nobody = `fabswarm-nobody-${Date.now()}.eth`;
    expect(await reg.getText(nobody, "description")).toBeNull();
    expect(await reg.textHistory(nobody, "description")).toEqual([]);
    expect(await reg.getAddress(nobody)).toBeNull();
  });
});
