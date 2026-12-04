import { describe, expect, test } from "vitest";
import { MILL_CARD, MILL_RULES } from "@pcbx/core";
import { prepareValue, PublishError } from "../src/ens-publish.ts";

describe("prepareValue", () => {
  test("a rate card or rules are schema-checked and written as canonical JSON, in either key spelling", () => {
    const messy = JSON.stringify(MILL_CARD, null, 2);
    const v = prepareValue("eth.pcbx.pcb.ratecard", messy);
    expect(v).not.toContain("\n");
    expect(JSON.parse(v)).toEqual(MILL_CARD);
    expect(prepareValue("eth.fabswarm.pcb.ratecard", messy)).toBe(v);
    expect(JSON.parse(prepareValue("eth.fabswarm.pcb.rules", JSON.stringify(MILL_RULES)))).toEqual(MILL_RULES);
  });
  test("an invalid card is refused before anything is signed", () => {
    expect(() => prepareValue("eth.pcbx.pcb.ratecard", "{\"v\":2}")).toThrow(PublishError);
    expect(() => prepareValue("eth.pcbx.pcb.ratecard", "not json")).toThrow(/must be JSON/);
    expect(() => prepareValue("eth.pcbx.pcb.rules", JSON.stringify({ ...MILL_RULES, minTrack: -1 }))).toThrow(/minTrack/);
  });
  test("other records are written as given", () => {
    expect(prepareValue("description", "a desktop mill")).toBe("a desktop mill");
  });
});
