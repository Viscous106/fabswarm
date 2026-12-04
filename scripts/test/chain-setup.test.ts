// chain-setup: deploy the JobBoard on a LOCAL anvil with the verifier actor's address, then fund the actors from anvil's
// dev account (there is no faucet in chain mode). Runs against a throwaway anvil.
import { createServer, type Server } from "node:http";
import { startAnvil, testClients, type Anvil } from "@fabswarm/adapter-evm/testing";
import { HEDERA_UNITS, SCALED_UNITS } from "@fabswarm/adapter-evm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { chainSetup, FUNDING } from "../src/chain-setup.ts";
import { generateEnv, parseActors, parseEnv } from "../src/keys.ts";

let anvil: Anvil;
beforeAll(async () => {
  anvil = await startAnvil();
});
afterAll(async () => anvil?.stop());

const actors = () => parseActors(parseEnv(generateEnv()), "fabswarm.eth");

describe("chainSetup", () => {
  test("deploys the contract (code at the address, block recorded) and funds each actor to its target in port units", async () => {
    const a = actors();
    const r = await chainSetup({ rpcUrl: anvil.rpcUrl, actors: a, units: SCALED_UNITS, log: () => {} });
    const c = testClients(anvil.rpcUrl);
    expect(await c.public.getCode({ address: r.contract })).not.toBe("0x");
    expect(r.startBlock).toBeGreaterThan(0n);
    expect(r.chainId).toBe(31337);
    for (const x of a) {
      const want = BigInt(FUNDING[x.id]) * SCALED_UNITS.rpcPerUnit;
      expect(await c.public.getBalance({ address: x.address as `0x${string}` }), x.id).toBe(want);
    }
    // the client has the money for bounties and prints; the cheating sim needs none
    expect(FUNDING.client).toBeGreaterThanOrEqual(10_000_000_000);
  }, 60_000);

  test("the verifier actor is the contract's verifier: only its address may post scores", async () => {
    const a = actors();
    const r = await chainSetup({ rpcUrl: anvil.rpcUrl, actors: a, units: SCALED_UNITS, log: () => {} });
    const c = testClients(anvil.rpcUrl);
    const { jobBoardAbi } = await import("@fabswarm/adapter-evm");
    const v = await c.public.readContract({ address: r.contract, abi: jobBoardAbi, functionName: "verifier" });
    expect((v as string).toLowerCase()).toBe(a.find((x) => x.id === "verifier")!.address);
  }, 60_000);

  test("refuses a chain that is not a local anvil (31337): the dev deployer key is public", async () => {
    let seen: Server | undefined;
    const url = await new Promise<string>((resolve) => {
      seen = createServer((req, res) => {
        let body = "";
        req.on("data", (d) => (body += d));
        req.on("end", () => {
          const id = (JSON.parse(body) as { id: number }).id;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ jsonrpc: "2.0", id, result: "0x128" })); // chain 296: Hedera testnet
        });
      }).listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(seen!.address() as { port: number }).port}`));
    });
    try {
      await expect(chainSetup({ rpcUrl: url, actors: actors(), units: HEDERA_UNITS, log: () => {} })).rejects.toThrow(/31337|anvil/);
    } finally {
      seen!.close();
    }
  });

  test("the log never contains a private key", async () => {
    const a = actors();
    const lines: string[] = [];
    await chainSetup({ rpcUrl: anvil.rpcUrl, actors: a, units: SCALED_UNITS, log: (l) => lines.push(l) });
    const text = lines.join("\n");
    for (const x of a) expect(text).not.toContain(x.key.slice(2));
  }, 60_000);
});
