import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";

// The package runs as plain TypeScript under Node's type stripping (no build step), like the rest of the workspace.
test("the entry point loads in plain node", () => {
  const url = pathToFileURL(join(import.meta.dirname, "..", "src", "index.ts")).href;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(url)}); console.log(typeof m.EnsRegistry, typeof m.viemReader)`], { encoding: "utf8" });
  expect(out.trim()).toBe("function function");
});
