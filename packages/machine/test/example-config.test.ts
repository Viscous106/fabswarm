// The example config for the Ender stays loadable: a typo in it, or a schema change that breaks it, fails here and not at the
// machine. Its devices and limits are placeholders (docs/MILL-RUNBOOK.md says which numbers must be measured before first use).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { MachineConfigSchema } from "../src/config.ts";

const example = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "..", "examples", name), "utf8"));

describe("examples/ender3-marlin.json", () => {
  test("is a valid Marlin config with the safety rules the Ender needs", () => {
    const c = MachineConfigSchema.parse(example("ender3-marlin.json"));
    expect(c.firmware).toBe("marlin");
    expect(c.toolpath.zsafe).toBeGreaterThanOrEqual(5); // approach and retract at least 5 mm above the work
    expect(c.grbl.home).toBe(false); // never homed: the head carries a cutting bit
    expect(c.marlin.relay.device).not.toBe(c.serial.device);
  });

  test("starts with isolation routing only: the first cut is the least risky one", () => {
    expect(MachineConfigSchema.parse(example("ender3-marlin.json")).operations).toEqual(["back"]);
  });
});
