// Designer commitment for commit-reveal (HLD §6.3). Encoded exactly like Solidity's
// abi.encode(uint256, address, bytes32, bytes32), so the phase-2 contract checks the same value.
import { encodeAbiParameters, keccak256, type Address } from "viem";
import type { Hex } from "./canonical.ts";

export function commitment(jobId: number, designer: Address, layoutHash: Hex, salt: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "bytes32" }, { type: "bytes32" }],
      [BigInt(jobId), designer, layoutHash, salt],
    ),
  );
}
