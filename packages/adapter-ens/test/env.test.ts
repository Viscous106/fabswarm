import { describe, expect, test } from "vitest";
import { describeRegistry, EnsConfigError, EnsRegistry, registryFromEnv } from "../src/index.ts";

describe("registryFromEnv", () => {
  test("off unless PCBX_REGISTRY=ens: the caller keeps the API registry", () => {
    expect(registryFromEnv({})).toBeNull();
    expect(registryFromEnv({ PCBX_REGISTRY: "api" })).toBeNull();
  });
  test("ens needs the first block of the records", () => {
    expect(() => registryFromEnv({ PCBX_REGISTRY: "ens" })).toThrow(EnsConfigError);
    expect(() => registryFromEnv({ PCBX_REGISTRY: "ens", PCBX_ENS_FROM_BLOCK: "soon" })).toThrow(/PCBX_ENS_FROM_BLOCK/);
  });
  test("ens reads through the configured RPC, mapping the app's names onto the ENS root", async () => {
    const urls: string[] = [];
    const bodies: string[] = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      urls.push(String(url));
      bodies.push(String(init?.body));
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 0, error: { code: -32000, message: "stop here" } }), { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const reg = registryFromEnv({ PCBX_REGISTRY: "ens", PCBX_ENS_FROM_BLOCK: "123", PCBX_ENS_RPC_URL: "http://rpc.test/" }, { fetch: f });
    expect(reg).toBeInstanceOf(EnsRegistry);
    await expect(reg!.getText("mill.fabswarm.eth", "eth.fabswarm.pcb.ratecard")).rejects.toThrow();
    expect(urls[0]).toBe("http://rpc.test/");
    // The call asks the Universal Resolver about mill.fabswarm.eth (DNS-encoded: 04 mill 08 fabswarm 03 eth 00).
    expect(bodies.join(" ").toLowerCase()).toContain("046d696c6c08666162737761726d0365746800");
  });
  test("describes itself without secrets", () => {
    expect(describeRegistry({})).toMatch(/API/);
    expect(describeRegistry({ PCBX_REGISTRY: "ens", PCBX_ENS_FROM_BLOCK: "9" })).toBe("ENS on Sepolia: fabswarm.eth, history from block 9");
  });
});
