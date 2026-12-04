import { inspect } from "node:util";
import { RemoteError } from "@fabswarm/core";
import { BaseError, ContractFunctionExecutionError, ContractFunctionRevertedError, encodeErrorResult, HttpRequestError, InsufficientFundsError, RawContractError, TimeoutError } from "viem";
import { describe, expect, test } from "vitest";
import { jobBoardAbi } from "../src/abi.ts";
import { ChainError, toRemoteError } from "../src/errors.ts";

const reverted = (errorName: string) =>
  new ContractFunctionExecutionError(
    new ContractFunctionRevertedError({ abi: jobBoardAbi, functionName: "commit", data: encodeErrorResult({ abi: jobBoardAbi, errorName: errorName as "NO_JOB" }) }),
    { abi: jobBoardAbi, functionName: "commit", args: [1n, "0x00"] },
  );

describe("contract and node errors become the same RemoteError codes the HTTP adapter raises", () => {
  test("a custom error keeps its name; NO_JOB is a 404 and the rest 409, as the API answers", () => {
    const a = toRemoteError(reverted("COMMIT_CLOSED"));
    expect(a).toBeInstanceOf(RemoteError);
    expect(a).toMatchObject({ code: "COMMIT_CLOSED", status: 409 });
    expect(toRemoteError(reverted("NO_JOB"))).toMatchObject({ code: "NO_JOB", status: 404 });
    expect(toRemoteError(reverted("BAD_AMOUNT"))).toMatchObject({ code: "BAD_AMOUNT", status: 400 });
  });

  test("raw revert data deep in the cause chain is decoded with the board ABI", () => {
    const raw = new BaseError("estimateGas failed", { cause: new RawContractError({ data: encodeErrorResult({ abi: jobBoardAbi, errorName: "SETTLED" }) }) });
    expect(toRemoteError(raw)).toMatchObject({ code: "SETTLED", status: 409 });
  });

  test("the node refusing a value above the balance is INSUFFICIENT_FUNDS, as from the local ledger", () => {
    expect(toRemoteError(new BaseError("x", { cause: new InsufficientFundsError() }))).toMatchObject({ code: "INSUFFICIENT_FUNDS", status: 409 });
    expect(toRemoteError(new Error("insufficient funds for gas * price + value"))).toMatchObject({ code: "INSUFFICIENT_FUNDS" });
  });

  test("anything else is RPC_ERROR (502) with the original error kept as the cause", () => {
    const boom = new Error("socket hang up");
    const e = toRemoteError(boom);
    expect(e).toBeInstanceOf(ChainError);
    expect(e).toMatchObject({ code: "RPC_ERROR", status: 502 });
    expect(e.cause).toEqual({ name: "Error", message: "socket hang up" }); // a redacted summary, never the raw error (see "no URL")
  });

  test("an unknown revert selector is REVERTED, not guessed", () => {
    expect(toRemoteError(new BaseError("x", { cause: new RawContractError({ data: "0xdeadbeef" }) }))).toMatchObject({ code: "REVERTED", status: 409 });
  });

  test("a RemoteError passes through unchanged", () => {
    const r = new RemoteError("NO_SIGNER", 400);
    expect(toRemoteError(r)).toBe(r);
  });
});

// viem 2.58.8 puts `URL: <rpc url>` into HttpRequestError / TimeoutError messages, and a hosted endpoint carries its API key in
// that URL. A ChainError is what leaves this package, and Node's util.inspect prints a non-enumerable `cause`: so the cause is a
// summary with every URL removed, never the viem error.
describe("no URL (and so no RPC API key) survives in a ChainError", () => {
  const URL_WITH_KEY = "https://rpc.example/v2/SECRETKEY";
  const body = { method: "eth_getLogs", params: [] };
  const leaky: [string, () => unknown][] = [
    ["viem HttpRequestError", () => new HttpRequestError({ url: URL_WITH_KEY, body, details: `Forbidden ${URL_WITH_KEY}` })],
    ["viem TimeoutError", () => new TimeoutError({ url: URL_WITH_KEY, body })],
    ["a plain Error quoting the URL", () => new Error(`fetch failed for ${URL_WITH_KEY}?token=SECRETKEY`)],
    ["a contract call wrapping the HTTP error", () => new ContractFunctionExecutionError(new HttpRequestError({ url: URL_WITH_KEY, body }), { abi: jobBoardAbi, functionName: "commit", args: [1n, "0x00"] })],
    ["a string", () => `GET ${URL_WITH_KEY} failed`],
  ];
  const surfaces = (e: Error): string[] => [
    e.message,
    String(e),
    e.stack ?? "",
    JSON.stringify(e),
    JSON.stringify(e, Object.getOwnPropertyNames(e)),
    inspect(e, { showHidden: true, depth: 10 }),
    inspect(e, { depth: 10 }),
    JSON.stringify((e as { cause?: unknown }).cause ?? null, (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v)),
  ];

  test.each(leaky)("toRemoteError(%s): the error, its cause, stack, inspect, JSON and String never contain the key", (_n, make) => {
    const e = toRemoteError(make()) as ChainError;
    expect(e).toBeInstanceOf(ChainError);
    for (const s of surfaces(e)) {
      expect(s).not.toContain("SECRETKEY");
      expect(s).not.toContain("rpc.example");
    }
    expect(e.cause).toMatchObject({ name: expect.any(String), message: expect.any(String) });
    expect(Object.keys(e.cause as object).sort()).toEqual(["message", "name"]);
  });

  test("the code and status are unchanged by the summary", () => {
    expect(toRemoteError(new HttpRequestError({ url: URL_WITH_KEY, body }))).toMatchObject({ code: "RPC_ERROR", status: 502 });
    expect(toRemoteError(new Error(`insufficient funds ${URL_WITH_KEY}`))).toMatchObject({ code: "INSUFFICIENT_FUNDS", status: 409 });
    expect(toRemoteError(reverted("SETTLED"))).toMatchObject({ code: "SETTLED", status: 409 });
  });

  test("a ChainError built directly with a leaky cause or message is redacted too, and the cause is not enumerable", () => {
    const e = new ChainError("TX_FAILED", 409, { cause: new HttpRequestError({ url: URL_WITH_KEY, body }), message: `see ${URL_WITH_KEY}` });
    for (const s of surfaces(e)) expect(s).not.toContain("SECRETKEY");
    expect(Object.keys(e)).not.toContain("cause");
    expect(e.message).toMatch(/^TX_FAILED: see /);
  });
});
