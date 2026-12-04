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
