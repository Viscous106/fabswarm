import type { BoardEvent } from "@fabswarm/core";
import { describe, expect, test } from "vitest";
import { artFromBytes, layoutEntries } from "../lib/boardArt.ts";
import { buildNameBook } from "../lib/names.ts";

// A 20 x 10 mm board: one through-hole header pin, one rotated SMD pad, a straight and a diagonal track on B.Cu, a via.
const PCB = `(kicad_pcb (version 20241229)
  (gr_rect (start 0 0) (end 20 10) (layer "Edge.Cuts"))
  (footprint "fabswarm:J" (layer "B.Cu") (at 5 5)
    (property "Reference" "J1")
    (fp_line (start -1 -1) (end 1 -1) (layer "B.SilkS"))
    (pad "1" thru_hole circle (at 0 0) (size 1.7 1.7) (drill 1) (layers "*.Cu") (net "A")))
  (footprint "fabswarm:R" (layer "B.Cu") (at 15 5 90)
    (property "Reference" "R1")
    (pad "1" smd roundrect (at 1 0 90) (size 1 1.5) (layers "B.Cu") (net "A")))
  (segment (start 5 5) (end 15 5) (width 0.4) (layer "B.Cu") (net "A"))
  (segment (start 15 5) (end 18 8) (width 0.4) (layer "B.Cu") (net "A"))
  (via (at 18 8) (size 0.8) (drill 0.4))
)`;

describe("boardArt", () => {
  test("a layout file becomes shapes in mm and the card's traits", () => {
    const art = artFromBytes(new TextEncoder().encode(PCB));
    expect(art).not.toBeNull();
    expect(art!.box).toEqual({ x: 0, y: 0, w: 20, h: 10 });
    expect(art!.back).toHaveLength(2);
    expect(art!.front).toHaveLength(0);
    expect(art!.back[0]).toEqual({ x1: 5, y1: 5, x2: 15, y2: 5, w: 0.4 });
    expect(art!.pads[0]).toMatchObject({ x: 5, y: 5, w: 1.7, h: 1.7, r: 0.85, drill: 1 }); // a circle: radius half its size
    expect(art!.pads[1]).toMatchObject({ w: 1, h: 1.5, r: 0.25, angle: 90 }); // roundrect corners, the pad's own angle
    expect(art!.silk).toHaveLength(1);
    expect(art!.traits).toEqual({ widthMm: 20, heightMm: 10, parts: 2, pads: 2, tracks: 2, copperMm: 14, holes: 2, layers: "B.Cu" });
  });

  test("bytes that are not a board, or a board without an outline, give no drawing (never a stand-in)", () => {
    expect(artFromBytes(new TextEncoder().encode("not a kicad file"))).toBeNull();
    expect(artFromBytes(new TextEncoder().encode(PCB.replace(/\(gr_rect[^\n]*\n/, "")))).toBeNull();
  });
});

describe("layoutEntries", () => {
  const A = "0x00000000000000000000000000000000000000a1";
  const B = "0x00000000000000000000000000000000000000b2";
  const book = buildNameBook([
    { name: "d1.fabswarm.eth", address: A, role: "designer" },
    { name: "d2.fabswarm.eth", address: B, role: "designer" },
  ] as never);
  const ev = (seq: number, jobId: number, type: string, data: Record<string, unknown>): BoardEvent => ({ seq, ts: 1000 + seq, jobId, type, data }) as BoardEvent;
  const events = [
    ev(1, 1, "Revealed", { designer: A, layoutHash: "0x" + "1".repeat(64), order: 1 }),
    ev(2, 1, "Revealed", { designer: B, layoutHash: "0x" + "2".repeat(64), order: 2 }),
    ev(3, 1, "Scored", { designer: A, pass: true, areaMm2: 522 }),
    ev(4, 1, "Scored", { designer: B, pass: true, areaMm2: 201 }),
    ev(5, 2, "Revealed", { designer: A, layoutHash: "0x" + "3".repeat(64), order: 1 }),
  ];
  const jobs = [
    { jobId: 1, winner: B.toUpperCase().replace("0X", "0x"), bounty: 300_000_000 },
    { jobId: 2, winner: null, bounty: 100_000_000 },
  ];

  test("newest job first, the winner first within a job, with its score and the bounty it won", () => {
    const out = layoutEntries(events, book, jobs);
    expect(out.map((e) => [e.jobId, e.designer.label, e.winner])).toEqual([
      [2, "d1.fabswarm.eth", false],
      [1, "d2.fabswarm.eth", true],
      [1, "d1.fabswarm.eth", false],
    ]);
    expect(out[1]).toMatchObject({ score: { pass: true, areaMm2: 201 }, bounty: 300_000_000, revealOrder: 2 });
    expect(out[2]!.bounty).toBeNull(); // only the winner shows a bounty
    expect(out[0]!.score).toBeNull(); // job 2 is not scored yet
  });

  test("one job only", () => {
    expect(layoutEntries(events, book, jobs, 1)).toHaveLength(2);
  });
});
