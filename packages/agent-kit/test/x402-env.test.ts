// PCBX_PAYMENTS=x402 in the kit: unset means "not x402", a mistake is an error that names the fix, and the payer's account is
// looked up from its own key (several agents share one environment), refusing a hollow account.
import { afterEach, describe, expect, test, vi } from "vitest";
import { x402PaymentsFromEnv } from "../src/x402.ts";

const KEY = `0x${"11".repeat(32)}`;
const env = { PCBX_PAYMENTS: "x402", PCBX_X402_MAX_TINYBARS: "100000000", PCBX_X402_FEE_PAYERS: "0.0.9185802" };
const mirror = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
afterEach(() => vi.unstubAllGlobals());

describe("x402PaymentsFromEnv", () => {
  test("unset is not x402; an unknown mode is refused", async () => {
    expect(await x402PaymentsFromEnv({}, KEY)).toBeNull();
    await expect(x402PaymentsFromEnv({ PCBX_PAYMENTS: "stripe" }, KEY)).rejects.toThrow(/only value is x402/);
  });

  test("the account is looked up from the key, and the port signs (signatureHeader) without ever showing a key", async () => {
    mirror(200, { account: "0.0.11702093", key: { _type: "ECDSA_SECP256K1", key: "ab" } });
    const port = await x402PaymentsFromEnv(env, KEY);
    expect(typeof port?.signatureHeader).toBe("function");
    expect(typeof port?.display).toBe("function");
    expect(port?.signatureHeader?.("abc")).toBe("abc");
    const asked = String((vi.mocked(fetch).mock.calls[0] as unknown[])[0]);
    expect(asked).toMatch(/\/accounts\/0x[0-9a-f]{40}$/);
    expect(asked).not.toContain(KEY.slice(2));
  });

  test("PCBX_HEDERA_ACCOUNT_ID skips the lookup", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    await x402PaymentsFromEnv({ ...env, PCBX_HEDERA_ACCOUNT_ID: "0.0.11702093" }, KEY);
    expect(f).not.toHaveBeenCalled();
  });

  test("a hollow account is refused with the fix; an unfunded address too", async () => {
    mirror(200, { account: "0.0.11702099", key: null });
    await expect(x402PaymentsFromEnv(env, KEY)).rejects.toThrow(/HOLLOW.*hedera-complete/s);
    mirror(404, { _status: { messages: [{ message: "Not found" }] } });
    await expect(x402PaymentsFromEnv(env, KEY)).rejects.toThrow(/fund that address first/);
  });

  test("a mirror node that cannot be reached is an error that says so, not a silent default", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    await expect(x402PaymentsFromEnv(env, KEY)).rejects.toThrow(/mirror node could not be asked/);
  });
});
