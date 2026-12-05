// What an evaluator needs from a .kicad_pcb, in the repo's units: lengths in integer hundredths of a mm (KiCad writes
// mm), angles in degrees. Footprint children are stored in footprint-local coordinates; `toBoard` places them.
import { child, children, isList, parseSExpr, SExprError, type SNode } from "./sexpr.ts";

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Pad {
  number: string;
  x: number;
  y: number;
  drill: number; // 0 for a surface-mount pad; the smaller dimension of an oval drill
  // For drawing the board (web gallery), not for ranking:
  shape: string; // "rect" | "roundrect" | "circle" | "oval" | ... as written
  w: number; // pad size before rotation
  h: number;
  angle: number; // degrees on the board (KiCad writes the pad's absolute angle)
  net: string;
}

export interface Footprint {
  ref: string;
  lib: string; // "Library:Name" as written in the file
  side: "F" | "B";
  x: number;
  y: number;
  rot: number; // degrees
  courtyard: Box | null; // bounding box of the courtyard, on the board
  pads: Pad[];
  silk: [number, number, number, number][]; // silkscreen strokes on the board (x1, y1, x2, y2), for drawing only
}

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  layer: string;
  net: string;
}

export interface Via {
  x: number;
  y: number;
  size: number;
  drill: number;
}

export interface Board {
  version: string | null;
  outline: Box | null; // bounding box of everything on Edge.Cuts
  footprints: Footprint[];
  segments: Segment[];
  vias: Via[];
}

const mm = (s: SNode | undefined): number => {
  if (typeof s !== "string") throw new SExprError("expected a number");
  const v = Number(s);
  if (!Number.isFinite(v)) throw new SExprError(`not a number: ${s}`);
  return Math.round(v * 100);
};
const num = (s: SNode | undefined, fallback = 0): number => (typeof s === "string" && Number.isFinite(Number(s)) ? Number(s) : fallback);
const str = (s: SNode | undefined): string => (typeof s === "string" ? s : "");
const xy = (node: SNode[] | undefined): [number, number] | null => (node ? [mm(node[1]), mm(node[2])] : null);

// KiCad's footprint transform, y pointing down: a footprint at (fx, fy) with orientation `rot` (counter-clockwise on
// screen) maps a local point to fx + x*cos + y*sin, fy - x*sin + y*cos. Checked against a real KiCad 10 board in the
// tests: rotated pads land exactly on the ends of the tracks routed to them.
export function toBoard(fx: number, fy: number, rot: number, x: number, y: number): [number, number] {
  if (rot === 0) return [fx + x, fy + y];
  const a = (rot * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [Math.round(fx + x * c + y * s), Math.round(fy - x * s + y * c)];
}

export const grow = (b: Box | null, x: number, y: number): Box =>
  b ? { x0: Math.min(b.x0, x), y0: Math.min(b.y0, y), x1: Math.max(b.x1, x), y1: Math.max(b.y1, y) } : { x0: x, y0: y, x1: x, y1: y };

// The points that bound one graphic item (line, rect, arc, circle, polygon), in its own coordinates.
function shapePoints(g: SNode[]): [number, number][] {
  const kind = str(g[0]).replace(/^(fp|gr)_/, "");
  const pts: [number, number][] = [];
  const add = (p: [number, number] | null) => p && pts.push(p);
  if (kind === "circle") {
    const c = xy(child(g, "center"));
    const e = xy(child(g, "end"));
    if (c && e) {
      const r = Math.round(Math.hypot(e[0] - c[0], e[1] - c[1]));
      pts.push([c[0] - r, c[1] - r], [c[0] + r, c[1] + r]);
    }
  } else if (kind === "poly") {
    for (const p of children(child(g, "pts") ?? [], "xy")) add(xy(p));
  } else if (kind === "rect") {
    const s = xy(child(g, "start"));
    const e = xy(child(g, "end"));
    if (s && e) pts.push(s, e, [s[0], e[1]], [e[0], s[1]]); // all four corners, so rotation keeps the whole rectangle
  } else {
    add(xy(child(g, "start")));
    add(xy(child(g, "mid")));
    add(xy(child(g, "end")));
  }
  return pts;
}

const layerOf = (g: SNode[]): string => str(child(g, "layer")?.[1]);

function readFootprint(f: SNode[]): Footprint {
  const at = child(f, "at");
  const fx = mm(at?.[1]);
  const fy = mm(at?.[2]);
  const rot = num(at?.[3]);
  const side = layerOf(f).startsWith("B.") ? "B" : "F";
  // The reference is a property in KiCad 8+ and an fp_text in older files.
  const refProp = children(f, "property").find((p) => p[1] === "Reference");
  const refText = children(f, "fp_text").find((t) => t[1] === "reference");
  const ref = str(refProp?.[2] ?? refText?.[2]);

  let courtyard: Box | null = null;
  for (const g of f) {
    if (!isList(g) || typeof g[0] !== "string" || !g[0].startsWith("fp_")) continue;
    if (!/^[FB]\.CrtYd$/.test(layerOf(g))) continue;
    for (const [x, y] of shapePoints(g)) {
      const [bx, by] = toBoard(fx, fy, rot, x, y);
      courtyard = grow(courtyard, bx, by);
    }
  }

  // Silkscreen lines and rectangles, placed on the board (circles and text are skipped: drawing only).
  const silk: [number, number, number, number][] = [];
  for (const g of f) {
    if (!isList(g) || (g[0] !== "fp_line" && g[0] !== "fp_rect") || !/^[FB]\.SilkS$/.test(layerOf(g))) continue;
    const s0 = xy(child(g, "start"));
    const e0 = xy(child(g, "end"));
    if (!s0 || !e0) continue;
    const corners: [number, number][] = g[0] === "fp_line" ? [s0, e0] : [s0, [e0[0], s0[1]], e0, [s0[0], e0[1]], s0];
    corners.slice(1).forEach(([x2, y2], i) => {
      const [x1, y1] = corners[i]!;
      const [ax, ay] = toBoard(fx, fy, rot, x1, y1);
      const [bx, by] = toBoard(fx, fy, rot, x2, y2);
      silk.push([ax, ay, bx, by]);
    });
  }

  const pads: Pad[] = children(f, "pad").map((p) => {
    const pa = child(p, "at");
    const [x, y] = toBoard(fx, fy, rot, mm(pa?.[1]), mm(pa?.[2]));
    const d = child(p, "drill");
    let drill = 0;
    if (d) {
      const vals = d.slice(1).filter((v): v is string => typeof v === "string" && Number.isFinite(Number(v)));
      drill = vals.length === 0 ? 0 : Math.min(...vals.map((v) => mm(v)));
    }
    const size = child(p, "size");
    return {
      number: str(p[1]),
      x,
      y,
      drill,
      shape: str(p[3]),
      w: size ? mm(size[1]) : 0,
      h: size ? mm(size[2] ?? size[1]) : 0,
      angle: num(pa?.[3], rot),
      net: str(child(p, "net")?.[1]),
    };
  });

  return { ref, lib: str(f[1]), side, x: fx, y: fy, rot, courtyard, pads, silk };
}

export function readBoard(text: string): Board {
  const top = parseSExpr(text);
  const pcb = top.find((n): n is SNode[] => isList(n) && n[0] === "kicad_pcb");
  if (!pcb) throw new SExprError("no (kicad_pcb ...) at the top");

  let outline: Box | null = null;
  for (const g of pcb) {
    if (!isList(g) || typeof g[0] !== "string" || !g[0].startsWith("gr_") || layerOf(g) !== "Edge.Cuts") continue;
    for (const [x, y] of shapePoints(g)) outline = grow(outline, x, y);
  }

  const segments: Segment[] = children(pcb, "segment").map((s) => {
    const [x1, y1] = xy(child(s, "start")) ?? [0, 0];
    const [x2, y2] = xy(child(s, "end")) ?? [0, 0];
    return { x1, y1, x2, y2, width: mm(child(s, "width")?.[1] ?? "0"), layer: layerOf(s), net: str(child(s, "net")?.[1]) };
  });
  // Arcs are tracks too; their length is counted along the chord through the midpoint (close enough to rank by).
  for (const a of children(pcb, "arc")) {
    const s = xy(child(a, "start"));
    const m = xy(child(a, "mid"));
    const e = xy(child(a, "end"));
    if (!s || !m || !e) continue;
    const width = mm(child(a, "width")?.[1] ?? "0");
    const layer = layerOf(a);
    const net = str(child(a, "net")?.[1]);
    segments.push({ x1: s[0], y1: s[1], x2: m[0], y2: m[1], width, layer, net }, { x1: m[0], y1: m[1], x2: e[0], y2: e[1], width, layer, net });
  }

  const vias: Via[] = children(pcb, "via").map((v) => {
    const [x, y] = xy(child(v, "at")) ?? [0, 0];
    return { x, y, size: mm(child(v, "size")?.[1] ?? "0"), drill: mm(child(v, "drill")?.[1] ?? "0") };
  });

  return {
    version: str(child(pcb, "version")?.[1]) || null,
    outline,
    footprints: children(pcb, "footprint").map(readFootprint),
    segments,
    vias,
  };
}
