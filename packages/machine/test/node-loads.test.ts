import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";

// vitest compiles TypeScript itself, so it accepts syntax Node's own type stripping rejects (enums, parameter
// properties, namespaces). The manufacturer loads this package under plain `node`, so load each module there.
const src = fileURLToPath(new URL("../src/", import.meta.url));

describe("every module loads under plain Node (type stripping)", () => {
  for (const f of readdirSync(src).filter((n) => n.endsWith(".ts"))) {
    test(f, () => {
      expect(() => execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(src + f).href)})`], { stdio: "pipe" })).not.toThrow();
    });
  }
});

describe("the package entry", () => {
  test("exports the pieces the manufacturer wires together", () => {
    const out = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", `const m = await import(${JSON.stringify(pathToFileURL(src + "index.ts").href)}); console.log(JSON.stringify(['clampGcode','GrblController','ArmSwitch','GrblMachine','createGrblMachine','loadMachineConfig','runPcb2gcode','takePhoto','openSerialTransport'].filter((k) => typeof m[k] !== 'function')))`],
      { encoding: "utf8" },
    );
    expect(JSON.parse(out)).toEqual([]);
  });
  test("a clamp round trip works under plain Node", () => {
    const out = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", `const { clampGcode } = await import(${JSON.stringify(pathToFileURL(src + "safety.ts").href)}); const r = clampGcode('G21\\nG90\\nG0 Z5\\nG0 X1 Y2', { x:[0,10], y:[0,10], zFloor:-1, zMax:10, maxFeed:100 }); console.log(r.lines.at(-2))`],
      { encoding: "utf8" },
    );
    expect(out.trim()).toBe("G0 X1 Y2");
  });
});
