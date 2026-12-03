import { describe, expect, test } from "vitest";
import { commitment } from "../src/commit.ts";

describe("commitment", () => {
  test("is keccak256 of abi.encode(uint256 jobId, address designer, bytes32 layoutHash, bytes32 salt)", () => {
    // Expected value computed outside this codebase: the four 32-byte words written out by hand,
    // hashed with `openssl dgst -keccak-256`. Solidity's abi.encode gives the same bytes in phase 2.
    const got = commitment(
      7,
      "0x000000000000000000000000000000000000dEaD",
      `0x${"11".repeat(32)}`,
      `0x${"22".repeat(32)}`,
    );
    expect(got).toBe("0x36e8b463f35d59dfcd8f408e4eae9a37564665f1180035dfb0f7b04d2b37fe64");
  });

  test("changes when the salt changes", () => {
    const base = ["0x000000000000000000000000000000000000dEaD", `0x${"11".repeat(32)}`] as const;
    expect(commitment(7, ...base, `0x${"22".repeat(32)}`)).not.toBe(commitment(7, ...base, `0x${"23".repeat(32)}`));
  });
});
