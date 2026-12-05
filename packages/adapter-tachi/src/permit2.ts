// Posting a token bounty with one Uniswap Permit2 signature (JobBoardToken's postJobWithPermit2).
//
// The client signs Permit2's PermitWitnessTransferFrom: permitted = (bounty token, amount), spender = the board, an
// unordered nonce, a deadline, and a witness that is the job's terms (PostJob). Anyone may then submit it to the board:
// Permit2 recovers the client from the signature and rebuilds the digest from what is submitted, so a relayer cannot
// change the terms, the bounty or the client, replay the signature or use it after the deadline. The board's tests
// (contracts/test/JobBoardTokenPermit2.t.sol) check each of those refusals.
import type { Address, Hex } from "viem";

// Where Permit2 lives on Ethereum and most EVM chains. Tachi has none: a deployment there uses its own (`tachi deploy`
// with plan.permit2 = "deploy" deploys the vendored SignatureTransfer).
export const CANONICAL_PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as Address;

// The witness type, field for field the board's POST_JOB_TYPEHASH.
export const POST_JOB_PERMIT2_TYPES = {
  PermitWitnessTransferFrom: [
    { name: "permitted", type: "TokenPermissions" },
    { name: "spender", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "witness", type: "PostJob" },
  ],
  TokenPermissions: [
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
  ],
  PostJob: [
    { name: "draftHash", type: "bytes32" },
    { name: "rulesHash", type: "bytes32" },
    { name: "commitDl", type: "uint64" },
    { name: "revealDl", type: "uint64" },
    { name: "scoreDl", type: "uint64" },
    { name: "bounty", type: "uint256" },
  ],
} as const;

export interface PostJobTerms {
  draftHash: Hex;
  rulesHash: Hex;
  commitDl: bigint;
  revealDl: bigint;
  scoreDl: bigint;
  bounty: bigint;
}

export interface PostJobPermit {
  permitted: { token: Address; amount: bigint };
  nonce: bigint;
  deadline: bigint;
}

// The EIP-712 typed data the client signs (viem's signTypedData input).
export function postJobPermit2TypedData(p: { permit2: Address; chainId: number; board: Address; permit: PostJobPermit; terms: PostJobTerms }) {
  return {
    domain: { name: "Permit2", chainId: p.chainId, verifyingContract: p.permit2 },
    types: POST_JOB_PERMIT2_TYPES,
    primaryType: "PermitWitnessTransferFrom" as const,
    message: { permitted: p.permit.permitted, spender: p.board, nonce: p.permit.nonce, deadline: p.permit.deadline, witness: p.terms },
  };
}

// A random unordered Permit2 nonce (any unused uint256 works; random ones never collide in practice).
export function randomPermit2Nonce(): bigint {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return BigInt(`0x${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`);
}

// What signs the permit: a viem local account (privateKeyToAccount) or anything with the same signTypedData.
export interface Permit2Signer {
  address: Address;
  signTypedData(typedData: ReturnType<typeof postJobPermit2TypedData>): Promise<Hex>;
}
