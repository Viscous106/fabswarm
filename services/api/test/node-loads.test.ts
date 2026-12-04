import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";

// vitest compiles TypeScript itself, so it accepts syntax Node's own type stripping rejects
// (parameter properties, enums, namespaces). The services run under plain `node`, so load each module there.
const src = fileURLToPath(new URL("../src/", import.meta.url));

describe("every module loads under plain Node (type stripping)", () => {
  for (const f of readdirSync(src).filter((n) => n.endsWith(".ts") && n !== "main.ts")) {
    test(f, () => {
      expect(() => execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(src + f).href)})`], { stdio: "pipe" })).not.toThrow();
    });
  }
});
