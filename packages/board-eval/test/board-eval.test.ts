import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashBytes } from "@fabswarm/core";
import { describe, expect, test } from "vitest";
import { evaluateBoard, evaluateFile, evaluateJob, parseSExpr, rank, readBoard, toBoard, type Entry } from "../src/index.ts";
import { boardText, type PartSpec } from "./fixture.ts";

// Three 4 x 2 mm parts in a row, 1 mm apart, on a board sized to fit them with a margin.
const ROW: PartSpec[] = [
  { ref: "R1", x: 5, y: 5, w: 4, h: 2 },
  { ref: "R2", x: 10, y: 5, w: 4, h: 2 },
  { ref: "R3", x: 15, y: 5, w: 4, h: 2 },
];

describe("parseSExpr", () => {
  test("reads nested lists, bare atoms and quoted strings with escapes", () => {
    expect(parseSExpr('(a 1.5 "two words" (b "q\\"uote"))')).toEqual([["a", "1.5", "two words", ["b", 'q"uote']]]);
  });
  test("refuses unbalanced input and runaway nesting", () => {
    expect(() => parseSExpr("(a (b)")).toThrow(/unbalanced/);
    expect(() => parseSExpr("(a))")).toThrow(/unbalanced/);
    expect(() => parseSExpr('(a "open')).toThrow(/unterminated/);
    expect(() => parseSExpr("(".repeat(300) + ")".repeat(300))).toThrow(/deeper/);
  });
});

describe("readBoard", () => {
  test("outline from a gr_rect or from gr_lines, in hundredths of a mm", () => {
    expect(readBoard(boardText({ w: 20, h: 10, parts: [] })).outline).toEqual({ x0: 0, y0: 0, x1: 2000, y1: 1000 });
    expect(readBoard(boardText({ w: 20, h: 10, parts: [], outline: "lines" })).outline).toEqual({ x0: 0, y0: 0, x1: 2000, y1: 1000 });
  });

  test("reference, side, courtyard and pads of a footprint", () => {
    const b = readBoard(boardText({ w: 20, h: 10, parts: [{ ref: "U1", x: 10, y: 5, w: 4, h: 2, side: "B", pads: [{ n: "1", x: -1, y: 0, drill: 0.8 }] }] }));
    const f = b.footprints[0]!;
    expect(f).toMatchObject({ ref: "U1", side: "B", x: 1000, y: 500, rot: 0, courtyard: { x0: 800, y0: 400, x1: 1200, y1: 600 } });
    expect(f.pads).toEqual([{ number: "1", x: 900, y: 500, drill: 80, shape: "circle", w: 160, h: 160, angle: 0, net: "N1" }]);
    expect(f.silk).toEqual([]); // the fixture draws only the courtyard
  });

  test("pad shape, size and angle are kept for drawing; a pad with no angle takes the footprint's rotation", () => {
    const b = readBoard(boardText({ w: 20, h: 10, parts: [{ ref: "R1", x: 10, y: 5, w: 4, h: 2, rot: 90, pads: [{ n: "1", x: -1, y: 0 }] }] }));
    expect(b.footprints[0]!.pads[0]).toMatchObject({ shape: "roundrect", w: 100, h: 150, angle: 90 });
  });

  test("a footprint rotated 90 degrees turns its courtyard and moves its pads as KiCad does (local +x goes up the screen)", () => {
    expect(toBoard(1000, 1000, 90, 100, 0)).toEqual([1000, 900]);
    expect(toBoard(1000, 1000, -90, 100, 0)).toEqual([1000, 1100]);
    expect(toBoard(1000, 1000, 180, 100, 50)).toEqual([900, 950]);
    const b = readBoard(boardText({ w: 20, h: 20, parts: [{ ref: "R1", x: 10, y: 10, rot: 90, w: 4, h: 2, pads: [{ n: "1", x: 1.5, y: 0 }] }] }));
    expect(b.footprints[0]!.courtyard).toEqual({ x0: 900, y0: 800, x1: 1100, y1: 1200 });
    expect(b.footprints[0]!.pads[0]).toMatchObject({ x: 1000, y: 850 });
  });

  test("tracks and vias", () => {
    const b = readBoard(boardText({ w: 20, h: 10, parts: [], tracks: [{ x1: 1, y1: 1, x2: 4, y2: 5, width: 0.4 }], vias: [{ x: 4, y: 5, drill: 0.6 }] }));
    expect(b.segments).toEqual([{ x1: 100, y1: 100, x2: 400, y2: 500, width: 40, layer: "B.Cu", net: "N1" }]);
    expect(b.vias).toEqual([{ x: 400, y: 500, size: 120, drill: 60 }]);
  });

  test("a file that is not a board is refused with a clear error", () => {
    expect(() => readBoard("(demo placeholder)")).toThrow(/kicad_pcb/);
    expect(() => readBoard("not even an s-expression (")).toThrow(/not a readable KiCad file/);
  });
});

describe("evaluateBoard", () => {
  test("size, tightness, gaps, routing and capability, measured exactly", () => {
    const e = evaluateFile(
      boardText({
        w: 20, h: 10, parts: ROW.map((p, i) => ({ ...p, pads: [{ n: String(i + 1), x: 0, y: 0, drill: 0.8 }] })),
        tracks: [{ x1: 5, y1: 5, x2: 10, y2: 5, width: 0.4 }, { x1: 10, y1: 5, x2: 15, y2: 5, width: 0.3 }],
        vias: [{ x: 15, y: 5, drill: 0.6 }],
      }),
    );
    expect(e).toMatchObject({
      width: 2000, height: 1000, areaMm2: 200,
      parts: 3, partsAreaMm2: 24, placementAreaMm2: 28, utilization: 120, placementFill: 140,
      meanGap: 100, minEdgeGap: 300, overlaps: 0,
      trackLength: 1000, segments: 2, vias: 1, holes: 4, minTrack: 30, minDrill: 60, missingCourtyards: [],
    });
  });

  test("the same parts on a smaller board are tighter: utilization rises as the area falls", () => {
    const loose = evaluateFile(boardText({ w: 30, h: 20, parts: ROW }));
    const tight = evaluateFile(boardText({ w: 18, h: 7, parts: ROW.map((p) => ({ ...p, x: p.x - 1, y: p.y - 1.5 })) }));
    expect(tight.areaMm2).toBeLessThan(loose.areaMm2);
    expect(tight.utilization).toBeGreaterThan(loose.utilization);
  });

  test("overlapping courtyards are counted, and a part without a courtyard falls back to its pads", () => {
    const e = evaluateBoard(readBoard(boardText({ w: 20, h: 10, parts: [{ ref: "A1", x: 5, y: 5, w: 4, h: 2 }, { ref: "A2", x: 6, y: 5, w: 4, h: 2 }] })));
    expect(e.overlaps).toBe(1);
    expect(e.meanGap).toBe(0);
    const b = readBoard(boardText({ w: 20, h: 10, parts: [{ ref: "J1", x: 5, y: 5, w: 2, h: 2, pads: [{ n: "1", x: -1, y: 0 }, { n: "2", x: 1, y: 0 }] }] }));
    b.footprints[0]!.courtyard = null;
    const e2 = evaluateBoard(b);
    expect(e2.missingCourtyards).toEqual(["J1"]);
    expect(e2.partsAreaMm2).toBe(0); // two pads on one line: a zero-height box, not an invented courtyard
  });

  test("a board with no outline cannot be evaluated", () => {
    expect(() => evaluateFile("(kicad_pcb (version 20260206))")).toThrow(/outline/);
  });
});

describe("rank", () => {
  const ev = (areaMm2: number, trackLength = 0, vias = 0) => ({ ...evaluateFile(boardText({ w: 20, h: 10, parts: ROW })), areaMm2, trackLength, vias });
  const e = (id: string, order: number, pass: boolean | null, evaluation: Entry["evaluation"]): Entry => ({ id, order, pass, evaluation });

  test("passed first, then smallest area, then shortest tracks, then fewest vias, then earliest reveal; unreadable last", () => {
    const ranked = rank([
      e("unreadable", 0, true, null),
      e("failed-small", 1, false, ev(50)),
      e("big", 2, true, ev(300)),
      e("small-long", 3, true, ev(100, 900)),
      e("small-short-vias", 4, true, ev(100, 500, 3)),
      e("small-short", 5, true, ev(100, 500, 1)),
      e("small-short-late", 6, null, ev(100, 500, 1)),
    ]);
    expect(ranked.map((x) => x.id)).toEqual(["small-short", "small-short-late", "small-short-vias", "small-long", "big", "failed-small", "unreadable"]);
  });
});

describe("evaluateJob", () => {
  const board = (w: number) => new TextEncoder().encode(boardText({ w, h: 10, parts: ROW }));
  const files = new Map<string, Uint8Array>();
  const put = (bytes: Uint8Array) => {
    const h = hashBytes(bytes);
    files.set(h, bytes);
    return h;
  };
  const a = put(board(30));
  const b = put(board(20));
  const forged = hashBytes(new TextEncoder().encode("what was revealed"));
  files.set(forged, board(18)); // the API serves different bytes than the designer revealed
  const job = {
    jobId: 7,
    winner: "0x00000000000000000000000000000000000000d2",
    reveals: [
      { designer: "0x00000000000000000000000000000000000000d1", layoutHash: a, order: 0 },
      { designer: "0x00000000000000000000000000000000000000D2", layoutHash: b, order: 1 },
      { designer: "0x00000000000000000000000000000000000000d3", layoutHash: forged, order: 2 },
    ],
    scores: [
      { designer: "0x00000000000000000000000000000000000000d1", pass: true, areaMm2: 300, reportHash: "0x" },
      { designer: "0x00000000000000000000000000000000000000d2", pass: true, areaMm2: 200, reportHash: "0x" },
    ],
  };
  const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  const fakeFetch = async (url: string): Promise<Response> => {
    const u = new URL(url);
    if (u.pathname === "/jobs/7") return json(job);
    if (u.pathname === "/registry/fabswarm.eth/text/eth.fabswarm.designers") return json({ value: JSON.stringify(["d1.fabswarm.eth", "d2.fabswarm.eth"]), block: 1 });
    const addr = u.pathname.match(/^\/registry\/(d[12])\.fabswarm\.eth\/address$/);
    if (addr) return json({ address: `0x00000000000000000000000000000000000000${addr[1]}` });
    const f = u.pathname.match(/^\/files\/(0x[0-9a-f]{64})$/);
    if (f && files.has(f[1]!)) return new Response(files.get(f[1]!)!.slice().buffer);
    return new Response("not found", { status: 404 });
  };

  test("fetches every revealed layout, re-hashes it, names the designers and ranks them", async () => {
    const r = await evaluateJob("http://api.test/", 7, { fetch: fakeFetch });
    expect(r.winner).toBe("0x00000000000000000000000000000000000000d2");
    expect(r.ranked.map((x) => [x.id, x.evaluation?.areaMm2 ?? null])).toEqual([
      ["d2.fabswarm.eth", 200],
      ["d1.fabswarm.eth", 300],
      ["0x00000000000000000000000000000000000000d3", null],
    ]);
    expect(r.ranked[2]!.error).toMatch(/does not hash/);
    expect(r.ranked[2]!.pass).toBeNull(); // never scored
  });

  test("an unknown job is a clear error", async () => {
    await expect(evaluateJob("http://api.test", 9, { fetch: fakeFetch })).rejects.toThrow(/no job 9/);
  });
});

describe("the command line", () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  test("ranks files and prints a table (and JSON with --json), under plain Node", () => {
    const dir = mkdtempSync(join(tmpdir(), "board-eval-"));
    writeFileSync(join(dir, "loose.kicad_pcb"), boardText({ w: 30, h: 20, parts: ROW }));
    writeFileSync(join(dir, "tight.kicad_pcb"), boardText({ w: 18, h: 7, parts: ROW }));
    writeFileSync(join(dir, "junk.kicad_pcb"), "(not a board)");
    const files = ["loose", "tight", "junk"].map((n) => join(dir, `${n}.kicad_pcb`));
    const out = execFileSync(process.execPath, [cli, ...files], { encoding: "utf8" });
    const lines = out.split("\n");
    expect(lines[1]).toMatch(/^1\s+tight\.kicad_pcb\s+not scored\s+126\b/);
    expect(lines[2]).toMatch(/^2\s+loose\.kicad_pcb\s+not scored\s+600\b/);
    expect(lines[3]).toMatch(/^3\s+junk\.kicad_pcb\s+unreadable/);
    const parsed = JSON.parse(execFileSync(process.execPath, [cli, "--json", ...files], { encoding: "utf8" })) as Entry[];
    expect(parsed.map((p) => p.id)).toEqual(["tight.kicad_pcb", "loose.kicad_pcb", "junk.kicad_pcb"]);
  });
});
