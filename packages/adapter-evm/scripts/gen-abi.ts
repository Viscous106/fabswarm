// Regenerates src/abi.ts from the forge artifact. Run `forge build` in contracts/ first.
//   pnpm -F @fabswarm/adapter-evm gen:abi
import { readFileSync, writeFileSync } from "node:fs";

const artifact = new URL("../../../contracts/out/JobBoard.sol/JobBoard.json", import.meta.url);
const target = new URL("../src/abi.ts", import.meta.url);
const abi = (JSON.parse(readFileSync(artifact, "utf8")) as { abi: unknown }).abi;
writeFileSync(
  target,
  `// The JobBoard ABI, copied from the forge artifact (contracts/out/JobBoard.sol/JobBoard.json) so viem can type the
// calls. test/abi.test.ts fails if it drifts from the compiled contract; after changing JobBoard.sol run
//   (cd contracts && forge build) && pnpm -F @fabswarm/adapter-evm gen:abi
export const jobBoardAbi = ${JSON.stringify(abi, null, 2)} as const;
`,
);

// Ratings (contracts/src/Ratings.sol): ABI and creation bytecode, so scripts/src/ratings.ts can deploy it on Hedera or Tachi.
// The paris build runs on both (Tachi's Cancun EVM accepts paris bytecode).
const ratings = JSON.parse(readFileSync(new URL("../../../contracts/out/Ratings.sol/Ratings.json", import.meta.url), "utf8")) as { abi: unknown; bytecode: { object: string } };
writeFileSync(
  new URL("../src/ratingsArtifact.ts", import.meta.url),
  `// GENERATED from contracts/out/Ratings.sol/Ratings.json by scripts/gen-abi.ts. Do not edit; after changing Ratings.sol run
//   (cd contracts && forge build) && pnpm -F @fabswarm/adapter-evm gen:abi
export const ratingsAbi = ${JSON.stringify(ratings.abi, null, 2)} as const;
export const ratingsBytecode = "${ratings.bytecode.object}" as const;
`,
);

// PrintEscrow (contracts/src/PrintEscrow.sol): the escrowed print payment.
const escrow = JSON.parse(readFileSync(new URL("../../../contracts/out/PrintEscrow.sol/PrintEscrow.json", import.meta.url), "utf8")) as { abi: unknown; bytecode: { object: string } };
writeFileSync(
  new URL("../src/escrowArtifact.ts", import.meta.url),
  `// GENERATED from contracts/out/PrintEscrow.sol/PrintEscrow.json by scripts/gen-abi.ts. Do not edit; after changing PrintEscrow.sol run
//   (cd contracts && forge build) && pnpm -F @fabswarm/adapter-evm gen:abi
export const printEscrowAbi = ${JSON.stringify(escrow.abi, null, 2)} as const;
export const printEscrowBytecode = "${escrow.bytecode.object}" as const;
`,
);
