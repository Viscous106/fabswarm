import { readFileSync } from "node:fs";
import { DEFAULT_ORDER, Draft, LIBRARY_FOOTPRINTS, LIBRARY_PADS, type Hex } from "@fabswarm/core";
import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY } from "@fabswarm/agent-kit";
import { buildDraft, DEFAULT_PRESET, PRESETS } from "../lib/control/presets.ts";
import { hbarToTinybars, parsePostForm } from "../lib/control/forms.ts";

const LIB = `0x${"ab".repeat(32)}` as Hex;
const manifest = JSON.parse(readFileSync(new URL("../../pipeline/library/manifest.json", import.meta.url), "utf8")) as Record<string, unknown>;
const ctx = { policy: DEFAULT_POLICY, spentToday: 0, library: LIB };

describe("presets: every draft is valid and uses only footprints of the pinned library", () => {
  it("offers the demo draft first, and at least two others", () => {
    expect(PRESETS[0]?.id).toBe(DEFAULT_PRESET);
    expect(PRESETS.length).toBeGreaterThanOrEqual(3);
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
  });

  it("the demo preset is the autopilot's draft (same title, parts, nets and limits)", () => {
    const d = buildDraft("sensor-led", LIB);
    expect(d.title).toBe("Sensor breakout with status LED");
    expect(d.parts).toEqual([{ ref: "J1", fp: "PinHeader_1x04_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "D1", fp: "LED_1206" }]);
    expect(d.nets).toEqual([
      { name: "VCC", pins: ["J1.1", "R1.1"] }, { name: "LED_A", pins: ["R1.2", "D1.1"] }, { name: "GND", pins: ["J1.4", "D1.2"] },
    ]);
    expect(d.limits).toEqual({ maxWidth: 6000, maxHeight: 4000 });
  });

  for (const p of PRESETS) {
    describe(p.id, () => {
      const d = buildDraft(p.id, LIB);
      it("passes the Draft schema, with the registry's library hash", () => {
        expect(Draft.safeParse(d).success).toBe(true);
        expect(d.library).toBe(LIB);
      });
      it("uses only footprints that are in pipeline/library/manifest.json", () => {
        for (const part of d.parts) expect(Object.keys(manifest)).toContain(part.fp);
      });
      it("never names a pin the footprint does not have, and connects every net to two pins", () => {
        const fp = new Map(d.parts.map((x) => [x.ref, x.fp]));
        for (const n of d.nets) {
          expect(n.pins.length).toBeGreaterThanOrEqual(2);
          for (const pin of n.pins) {
            const [ref, num] = pin.split(".");
            expect(Number(num)).toBeLessThanOrEqual(LIBRARY_PADS[fp.get(ref!)!]);
          }
        }
      });
      it("has a title and a one-line description for the picker", () => {
        expect(d.title.length).toBeGreaterThan(3);
        expect(p.blurb.length).toBeGreaterThan(10);
      });
    });
  }

  it("the library list in core matches the manifest (so the check above means something)", () => {
    expect([...LIBRARY_FOOTPRINTS].sort()).toEqual(Object.keys(manifest).sort());
  });

  it("an unknown preset is an error, not a default", () => {
    expect(() => buildDraft("nope", LIB)).toThrow(/unknown preset/);
  });
});

describe("hbarToTinybars: exact decimal arithmetic, no floats", () => {
  it.each([["1", 100_000_000], ["0.5", 50_000_000], ["3", 300_000_000], ["0.00000001", 1], ["2.5", 250_000_000], ["0.1", 10_000_000], ["1.", null], [".5", null], ["", null], ["-1", null], ["1e3", null], ["0.123456789", null], ["abc", null], ["1,5", null], ["0x10", null], [" 2 ", 200_000_000]])(
    "%j -> %s",
    (s, want) => expect(hbarToTinybars(s)).toBe(want),
  );
});

describe("parsePostForm: validated against the kit's budget before anything is sent", () => {
  const good = { preset: "sensor-led", bountyHbar: "3", windowMinutes: "1" };

  it("accepts a good form", () => {
    expect(parsePostForm(good, ctx)).toEqual({ ok: true, value: { preset: "sensor-led", bountyTinybar: 300_000_000, windowMinutes: 1, order: DEFAULT_ORDER } });
  });

  it("rejects an unknown preset", () => {
    const r = parsePostForm({ ...good, preset: "nope" }, ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.preset).toMatch(/choose/i);
  });

  it("rejects a bounty that is not a positive amount", () => {
    for (const bountyHbar of ["", "0", "-2", "abc", "1.123456789"]) {
      const r = parsePostForm({ ...good, bountyHbar }, ctx);
      expect(r.ok, bountyHbar).toBe(false);
      if (!r.ok) expect(r.errors.bountyHbar).toBeTruthy();
    }
  });

  it("rejects a bounty over the kit's per-bounty limit, quoting the limit", () => {
    const r = parsePostForm({ ...good, bountyHbar: "5.00000001" }, ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.bountyHbar).toMatch(/limit.*5 HBAR/);
    expect(parsePostForm({ ...good, bountyHbar: "5" }, ctx).ok).toBe(true);
  });

  it("rejects a bounty that would take today's spending over the daily limit", () => {
    const r = parsePostForm({ ...good, bountyHbar: "3" }, { ...ctx, spentToday: 800_000_000 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.bountyHbar).toMatch(/today/);
    expect(parsePostForm({ ...good, bountyHbar: "2" }, { ...ctx, spentToday: 800_000_000 }).ok).toBe(true);
  });

  it("window length is a whole number of minutes, from 1 to 60", () => {
    for (const windowMinutes of ["", "0", "1.5", "-1", "61", "abc", "1e1", "0x2"]) {
      const r = parsePostForm({ ...good, windowMinutes }, ctx);
      expect(r.ok, windowMinutes).toBe(false);
      if (!r.ok) expect(r.errors.windowMinutes).toMatch(/whole/);
    }
    for (const windowMinutes of ["1", "2", "60", " 3 "]) expect(parsePostForm({ ...good, windowMinutes }, ctx).ok).toBe(true);
  });

  it("reports every wrong field at once", () => {
    const r = parsePostForm({ preset: "x", bountyHbar: "0", windowMinutes: "0" }, ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["bountyHbar", "preset", "windowMinutes"]);
  });

  it("treats missing fields as empty", () => {
    expect(parsePostForm({}, ctx).ok).toBe(false);
  });
});

describe("the order form, like a fab's quote page", () => {
  const ctx = { policy: { maxPerBoard: 200_000_000, maxPerDay: 1_000_000_000, maxBounty: 500_000_000, askHumanAbove: 200_000_000 }, spentToday: 0 };
  const good = { preset: "sensor-led", bountyHbar: "3", windowMinutes: "1" };

  it("reads quantity, thickness, copper, finish and mask", () => {
    const r = parsePostForm({ ...good, qty: "10", thickness: "120", copper: "2", finish: "enig", mask: "black" }, ctx);
    expect(r).toMatchObject({ ok: true, value: { order: { qty: 10, thickness: 120, copper: 2, finish: "enig", mask: "black" } } });
  });

  it("refuses values no fab offers, and says which", () => {
    const r = parsePostForm({ ...good, thickness: "150", finish: "gold", qty: "0" }, ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.order).toMatch(/qty.*thickness.*finish/s);
  });

  it("a default order is left out of the draft (the same bytes as before), any other order is part of it", () => {
    expect("order" in buildDraft("sensor-led", LIB)).toBe(false);
    expect("order" in buildDraft("sensor-led", LIB, DEFAULT_ORDER)).toBe(false);
    expect(buildDraft("sensor-led", LIB, { ...DEFAULT_ORDER, qty: 10 }).order).toEqual({ ...DEFAULT_ORDER, qty: 10 });
  });
});
