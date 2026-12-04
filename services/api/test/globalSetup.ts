import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Compile contracts/ ONCE for the whole suite (chain mode tests deploy the JobBoard artifact on a spawned anvil), with
// the local solc (no network). Test files run in parallel, so building per file would race on contracts/out.
// FOUNDRY_SOLC may point at a specific solc 0.8.33; otherwise the `solc` on PATH is used.
export default function setup(): void {
  const cwd = fileURLToPath(new URL("../../../contracts/", import.meta.url));
  let solc = process.env.FOUNDRY_SOLC;
  if (!solc) {
    try {
      // `command -v` is POSIX shell; Windows has `where` (it may print several matches: the first is the one that runs)
      const found = process.platform === "win32" ? execFileSync("where", ["solc"], { encoding: "utf8" }) : execFileSync("sh", ["-c", "command -v solc"], { encoding: "utf8" });
      solc = found.split(/\r?\n/)[0]!.trim() || undefined;
    } catch {
      solc = undefined;
    }
  }
  try {
    execFileSync("forge", ["build"], { cwd, stdio: "pipe", env: { ...process.env, ...(solc ? { FOUNDRY_SOLC: solc } : {}) } });
  } catch (e) {
    const err = e as { stderr?: Buffer; message: string };
    throw new Error(`forge build failed in ${cwd} (the chain-mode tests need Foundry and solc 0.8.33): ${err.stderr?.toString() || err.message}`);
  }
}
