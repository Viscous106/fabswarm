import { RemoteError } from "@pcbx/core";
import { BaseError, ContractFunctionExecutionError, ContractFunctionRevertedError, encodeErrorResult, InsufficientFundsError, RawContractError } from "viem";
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
    expect(e.cause).toBe(boom);
  });

  test("an unknown revert selector is REVERTED, not guessed", () => {
    expect(toRemoteError(new BaseError("x", { cause: new RawContractError({ data: "0xdeadbeef" }) }))).toMatchObject({ code: "REVERTED", status: 409 });
  });

  test("a RemoteError passes through unchanged", () => {
    const r = new RemoteError("NO_SIGNER", 400);
    expect(toRemoteError(r)).toBe(r);
  });
});
