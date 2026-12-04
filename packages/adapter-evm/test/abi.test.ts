import { describe, expect, test } from "vitest";
import { BOARD_CODES, CONTRACT_ERRORS } from "../src/errors.ts";
import { jobBoardAbi } from "../src/abi.ts";
import { loadJobBoardArtifact } from "../src/testing.ts";

describe("the adapter's ABI is the compiled contract's ABI", () => {
  test("src/abi.ts equals the forge artifact (regenerate it if the contract changed)", () => {
    expect(jobBoardAbi).toEqual(loadJobBoardArtifact().abi);
  });

  test("every LocalJobBoard BoardError code (and the ledger's BAD_AMOUNT) is a contract error of the same name", () => {
    const names = jobBoardAbi.filter((x) => x.type === "error").map((x) => x.name);
    for (const c of BOARD_CODES) expect(names).toContain(c);
    expect(names).toContain("BAD_AMOUNT");
    expect([...names].sort()).toEqual([...CONTRACT_ERRORS].sort());
  });
});
