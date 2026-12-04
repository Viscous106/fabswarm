// G-code safety: the last gate between a toolpath file and a spinning bit.
//
//   clampGcode(text, limits, options) -> { gcode, lines, report }
//
// DESIGN
//  * The output is never the input. Every line is rebuilt from the parsed numbers, so no comment, no `$` setting, no
//    GRBL realtime byte (! ~ ? ^X) and no unparsed word can reach the controller. Only the words listed in GOOD_G /
//    GOOD_M survive, and each one is re-emitted in a fixed canonical form.
//  * Output is always metric (G21) and ABSOLUTE (G90). Relative moves are converted using the tracked position, so
//    the controller cannot drift away from the path that was validated, and the program does not depend on what mode
//    the controller was left in by a previous job (the preamble sets it).
//  * The position is tracked exactly, in integer units of 0.1 micron (U), so a thousand relative steps of 0.1 mm land
//    on exactly 100 and never creep past a limit through floating-point error.
//  * Words in one block are executed in the controller's order (units, distance mode, then motion), not the written
//    order, so `G1 X5 G91` is a relative move exactly as GRBL would run it.
//  * Anything not understood, or that could change what the limits mean, is REFUSED with a typed error carrying the
//    source line number: unknown G/M codes, G92/G10/G54..G59 (coordinate systems), G28/G30/G53, `$` commands,
//    unit changes, relative moves from an unknown position, arcs that cannot be bounded, a missing feed.
//
// RULING: out of bounds is REJECTED by default (option `outOfBounds: "clamp"` to clamp instead). Clamping a coordinate
// moves a track: the milled copper no longer matches the verified layout, which the client paid for and the verifier
// checked, so a board that "fits" after clamping can be a short circuit or an open one. Rejecting surfaces the problem
// before any motion. Clamping is for an operator who knows a small overshoot (e.g. a bit radius past the bed edge) is
// harmless. Arcs are never clamped (moving an endpoint changes the whole arc): an arc that leaves the envelope is always
// rejected. A feed above the cap is always CAPPED, not rejected: a slower cut cannot change geometry or hurt the machine.
//
// ASSUMPTIONS that are configuration, not facts: the limits are in WORK coordinates (the operator zeroes the machine on
// the board's corner and surface, and the program is validated against that zero); the head starts somewhere inside the
// envelope; G54 is the work coordinate system the operator zeroed.

const U = 1e4; // integer units per mm
const IN = 254000; // integer units per inch

export type GcodeErrorCode =
  | "SYNTAX" | "UNKNOWN_CODE" | "UNSAFE_CODE" | "COORD_SYSTEM" | "MODAL_CONFLICT" | "DUPLICATE_WORD"
  | "UNITS_MISSING" | "UNIT_CHANGE" | "POSITION_UNKNOWN" | "OUT_OF_BOUNDS" | "Z_BELOW_FLOOR" | "Z_ABOVE_MAX"
  | "FEED_MISSING" | "FEED_INVALID" | "SPINDLE_INVALID" | "SPINDLE_OVER_LIMIT" | "SPINDLE_SPEED_MISSING" | "SPINDLE_OFF_CUTTING"
  | "ARC_UNBOUNDED" | "AFTER_END" | "EMPTY_PROGRAM";

export class GcodeError extends Error {
  code: GcodeErrorCode;
  line: number;
  constructor(code: GcodeErrorCode, line: number, message: string) {
    super(`line ${line}: ${message}`);
    this.name = "GcodeError";
    this.code = code;
    this.line = line;
  }
}

// All numbers in millimetres (and mm/min); the work-coordinate envelope of the stock.
export interface Limits {
  x: [number, number];
  y: [number, number];
  zFloor: number; // the deepest the tip may go
  zMax: number; // the highest it may go
  maxFeed: number; // mm/min cap
  maxSpindle?: number; // in the controller's S units
}

export interface ClampOptions {
  outOfBounds?: "reject" | "clamp"; // default "reject"
  rapidRate?: number; // mm/min assumed for G0 in the time estimate (default 1000)
  maxDwell?: number; // longest G4 allowed, seconds (default 60)
  spindleRequiredBelowZ?: number; // a move ending below this Z needs the spindle on (default 0; -Infinity disables)
}

export interface ClampEvent {
  line: number;
  kind: "x" | "y" | "z" | "feed" | "spindle";
  from: number;
  to: number;
}

export interface Preview {
  lines: number;
  bbox: { min: [number | null, number | null, number | null]; max: [number | null, number | null, number | null] } | null;
  pathLength: number; // mm, cutting + rapid (a move whose start axis is unknown counts only its known axes)
  cuttingLength: number;
  rapidLength: number;
  estimatedSeconds: number;
  minZ: number | null;
  maxFeed: number; // the largest F emitted, mm/min
  maxSpindle: number;
}

export interface ClampReport {
  preview: Preview;
  clamps: ClampEvent[];
  warnings: string[];
}

export interface ClampResult {
  gcode: string;
  lines: string[];
  report: ClampReport;
}

export const PREAMBLE: readonly string[] = ["G21", "G90", "G94", "G17", "G54", "M5"];

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const pair = (p: unknown): p is [number, number] => Array.isArray(p) && p.length === 2 && finite(p[0]) && finite(p[1]) && p[0] < p[1] && Math.abs(p[0]) <= 1e6 && Math.abs(p[1]) <= 1e6;

export function assertLimits(l: Limits): void {
  if (!pair(l.x)) throw new RangeError("limits.x must be [min, max] with min < max, finite");
  if (!pair(l.y)) throw new RangeError("limits.y must be [min, max] with min < max, finite");
  if (!finite(l.zFloor) || !finite(l.zMax) || !(l.zFloor < l.zMax) || Math.abs(l.zFloor) > 1e6 || Math.abs(l.zMax) > 1e6) throw new RangeError("limits.zFloor must be below limits.zMax, both finite");
  if (!finite(l.maxFeed) || l.maxFeed <= 0 || l.maxFeed > 1e6) throw new RangeError("limits.maxFeed must be a positive number (mm/min)");
  if (l.maxSpindle !== undefined && (!finite(l.maxSpindle) || l.maxSpindle <= 0 || l.maxSpindle > 1e7)) throw new RangeError("limits.maxSpindle must be a positive number when given");
}

interface Opts {
  clamp: boolean;
  rapidRate: number;
  maxDwell: number;
  spindleBelowU: number; // integer units; -Infinity disables
}

function resolveOptions(o: ClampOptions | undefined): Opts {
  const outOfBounds = o?.outOfBounds ?? "reject";
  if (outOfBounds !== "reject" && outOfBounds !== "clamp") throw new RangeError(`outOfBounds must be "reject" or "clamp"`);
  const rapidRate = o?.rapidRate ?? 1000;
  if (!finite(rapidRate) || rapidRate <= 0) throw new RangeError("rapidRate must be a positive number");
  const maxDwell = o?.maxDwell ?? 60;
  if (!finite(maxDwell) || maxDwell < 0) throw new RangeError("maxDwell must be a number >= 0");
  const below = o?.spindleRequiredBelowZ ?? 0;
  if (typeof below !== "number" || Number.isNaN(below) || below === Infinity) throw new RangeError("spindleRequiredBelowZ must be a number (or -Infinity)");
  return { clamp: outOfBounds === "clamp", rapidRate, maxDwell, spindleBelowU: below === -Infinity ? -Infinity : Math.round(below * U) };
}

// ---------------------------------------------------------------------------------------------------------------
// The accepted subset.
const GOOD_G: Record<string, string> = { "0": "motion", "1": "motion", "2": "motion", "3": "motion", "4": "dwell", "17": "plane", "20": "units", "21": "units", "54": "wcs", "90": "dist", "91": "dist", "91.1": "arc", "94": "feed" };
const COORD_G = new Set(["10", "55", "56", "57", "58", "59", "59.1", "59.2", "59.3", "92", "92.1", "92.2", "92.3"]);
const UNSAFE_G = new Set(["28", "28.1", "30", "30.1", "53", "38.2", "38.3", "38.4", "38.5", "43.1"]);
const GOOD_M: Record<string, string> = { "2": "stop", "30": "stop", "3": "spindle", "5": "spindle", "9": "coolant" };
const VALUE_LETTERS = new Set(["X", "Y", "Z", "I", "J", "K", "F", "S", "P", "R", "N"]);

interface Word {
  letter: string;
  num: number;
}

const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)/y;

// One source line -> its words. Comments are dropped; anything that is not a letter followed by a plain number is refused.
function lexLine(raw: string, ln: number, warnings: string[]): Word[] {
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (!((c >= 0x20 && c <= 0x7e) || c === 0x09)) throw new GcodeError("SYNTAX", ln, `control or non-ASCII character 0x${c.toString(16)}`);
  }
  let code = "";
  let inParen = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inParen) {
      if (ch === ")") {
        inParen = false;
        code += " ";
      }
    } else if (ch === "(") inParen = true;
    else if (ch === ";") break;
    else if (ch === ")") throw new GcodeError("SYNTAX", ln, "unmatched )");
    else code += ch;
  }
  if (inParen) throw new GcodeError("SYNTAX", ln, "unterminated ( comment");
  code = code.trim();
  if (code === "") return [];
  if (code === "%") {
    warnings.push(`line ${ln}: program delimiter % dropped`);
    return [];
  }
  if (code.startsWith("$")) throw new GcodeError("UNSAFE_CODE", ln, `controller command ${JSON.stringify(code.slice(0, 20))} is not G-code and is never streamed`);
  const words: Word[] = [];
  let i = 0;
  while (i < code.length) {
    while (code[i] === " " || code[i] === "\t") i++;
    if (i >= code.length) break;
    const letter = code[i]!;
    if (letter === "/" && words.every((w) => w.letter === "N")) {
      warnings.push(`line ${ln}: block delete (/) treated as an ordinary line, so every controller runs it`);
      i++;
      continue;
    }
    if (!/[A-Za-z]/.test(letter)) throw new GcodeError("SYNTAX", ln, `expected a letter, found ${JSON.stringify(letter)}`);
    i++;
    while (code[i] === " " || code[i] === "\t") i++;
    NUMBER.lastIndex = i;
    const m = NUMBER.exec(code);
    if (!m) throw new GcodeError("SYNTAX", ln, `word ${letter.toUpperCase()} has no plain number (no expressions, parameters or exponents)`);
    i += m[0].length;
    const num = Number(m[0]);
    if (!Number.isFinite(num)) throw new GcodeError("SYNTAX", ln, `bad number ${m[0]}`);
    words.push({ letter: letter.toUpperCase(), num });
  }
  return words;
}

interface Block {
  g: string[];
  m: string[];
  v: Map<string, number>;
}

function classify(words: Word[], ln: number): Block {
  const b: Block = { g: [], m: [], v: new Map() };
  const groups = new Set<string>();
  const group = (name: string) => {
    if (groups.has(name)) throw new GcodeError("MODAL_CONFLICT", ln, `two commands from the same modal group (${name}) in one block`);
    groups.add(name);
  };
  for (const w of words) {
    if (w.letter === "G") {
      const tenths = w.num * 10;
      const key = w.num >= 0 && w.num < 1000 && Math.abs(tenths - Math.round(tenths)) < 1e-9 ? String(Math.round(tenths) / 10) : "";
      if (COORD_G.has(key)) throw new GcodeError("COORD_SYSTEM", ln, `G${key} changes offsets or coordinate systems, which would invalidate the limits`);
      if (UNSAFE_G.has(key)) throw new GcodeError("UNSAFE_CODE", ln, `G${key} (homing, predefined positions, machine coordinates, probing, tool length) is not allowed`);
      const grp = GOOD_G[key];
      if (grp === undefined) throw new GcodeError("UNKNOWN_CODE", ln, `G${w.num} is not supported`);
      group(`G ${grp === "dwell" ? "motion" : grp}`); // a dwell may not share a block with a motion command
      b.g.push(key);
    } else if (w.letter === "M") {
      const key = Number.isInteger(w.num) ? String(w.num) : "";
      const grp = GOOD_M[key];
      if (grp === undefined) throw new GcodeError("UNKNOWN_CODE", ln, `M${w.num} is not supported${["0", "1", "6"].includes(key) ? " (pauses and tool changes are not allowed inside a streamed file: split the job per tool and re-arm between files)" : ""}`);
      group(`M ${grp}`);
      b.m.push(key);
    } else if (VALUE_LETTERS.has(w.letter)) {
      if (b.v.has(w.letter)) throw new GcodeError("DUPLICATE_WORD", ln, `word ${w.letter} repeated in one block`);
      if (w.letter === "N" && (!Number.isInteger(w.num) || w.num < 0 || w.num > 9_999_999)) throw new GcodeError("SYNTAX", ln, "line number N must be an integer 0..9999999");
      b.v.set(w.letter, w.num);
    } else throw new GcodeError("UNKNOWN_CODE", ln, `word ${w.letter} is not supported (only X Y Z I J K F S P R N, plus G and M codes)`);
  }
  return b;
}

// ---------------------------------------------------------------------------------------------------------------
const fmt = (u: number): string => {
  const a = Math.abs(u);
  const ip = Math.floor(a / U);
  const fp = Math.round(a - ip * U);
  const s = fp === 0 ? String(ip) : `${ip}.${String(fp).padStart(4, "0").replace(/0+$/, "")}`;
  return u < 0 && s !== "0" ? `-${s}` : s;
};
const mod2pi = (a: number) => {
  const t = 2 * Math.PI;
  return ((a % t) + t) % t;
};

type Axis = "x" | "y" | "z";

export function clampGcode(text: string, limits: Limits, options?: ClampOptions): ClampResult {
  assertLimits(limits);
  const o = resolveOptions(options);
  const lim = {
    x: [Math.round(limits.x[0] * U), Math.round(limits.x[1] * U)] as const,
    y: [Math.round(limits.y[0] * U), Math.round(limits.y[1] * U)] as const,
    zFloor: Math.round(limits.zFloor * U),
    zMax: Math.round(limits.zMax * U),
    feed: Math.round(limits.maxFeed * U),
    spindle: limits.maxSpindle === undefined ? Infinity : Math.round(limits.maxSpindle * U),
  };

  const out: string[] = [];
  const clamps: ClampEvent[] = [];
  const warnings: string[] = [];
  const st = {
    unit: null as "mm" | "in" | null,
    relative: false,
    motion: null as string | null,
    feed: null as number | null, // integer units, after the cap
    speed: null as number | null,
    spindleOn: false,
    ended: false,
    pos: { x: null, y: null, z: null } as Record<Axis, number | null>,
  };
  const bb = { min: [null, null, null] as (number | null)[], max: [null, null, null] as (number | null)[] };
  let any = false;
  let cutting = 0;
  let rapid = 0;
  let seconds = 0;
  let minZ: number | null = null;
  let maxFeed = 0;
  let maxSpindle = 0;
  let moves = 0;
  let lastLine = 1;

  const seen = (p: Record<Axis, number | null>) => {
    any = true;
    (["x", "y", "z"] as const).forEach((a, i) => {
      const v = p[a];
      if (v === null) return;
      if (bb.min[i] === null || v < bb.min[i]!) bb.min[i] = v;
      if (bb.max[i] === null || v > bb.max[i]!) bb.max[i] = v;
    });
    if (p.z !== null && (minZ === null || p.z < minZ)) minZ = p.z;
  };

  const lines = text.split(/\r\n|\r|\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const ln = idx + 1;
    const words = lexLine(lines[idx]!, ln, warnings);
    if (words.length === 0) continue;
    lastLine = ln;
    const b = classify(words, ln);
    if (st.ended) throw new GcodeError("AFTER_END", ln, "commands after the end of the program (M2/M30)");
    const has = (l: string) => b.v.has(l);
    const val = (l: string) => b.v.get(l)!;
    const clampEvent = (kind: ClampEvent["kind"], from: number, to: number) => clamps.push({ line: ln, kind, from: from / U, to: to / U });
    const reject = (code: GcodeErrorCode, msg: string): never => {
      throw new GcodeError(code, ln, msg);
    };

    // 1. units, distance mode (the controller applies these before the motion in the same block)
    for (const g of b.g) {
      if (g === "20" || g === "21") {
        const u = g === "20" ? "in" : "mm";
        if (st.unit !== null && st.unit !== u) reject("UNIT_CHANGE", `units changed from ${st.unit} to ${u} mid-file`);
        st.unit = u;
      } else if (g === "90") st.relative = false;
      else if (g === "91") st.relative = true;
    }
    const motionG = b.g.find((g) => GOOD_G[g] === "motion");
    const dwell = b.g.includes("4");
    const axisWords = ["X", "Y", "Z"].filter(has);
    const offsetWords = ["I", "J", "K", "R"].filter(has);
    if ((has("F") || axisWords.length > 0 || offsetWords.length > 0) && st.unit === null) reject("UNITS_MISSING", "no G20/G21 before the first value in millimetres or inches");
    const toU = (n: number): number => {
      if (Math.abs(n) > 1e9) reject("OUT_OF_BOUNDS", `value ${n} is absurdly large`);
      return Math.round(n * (st.unit === "in" ? IN : U)) + 0;
    };

    // 2. feed word
    if (has("F")) {
      const f = toU(val("F"));
      if (!(f > 0)) reject("FEED_INVALID", "feed rate must be a positive number");
      let used = f;
      if (f > lim.feed) {
        clampEvent("feed", f, lim.feed);
        used = lim.feed;
      }
      st.feed = used;
      maxFeed = Math.max(maxFeed, used);
      out.push(`F${fmt(used)}`);
    }

    // 3. spindle speed and control
    let speedWord: number | null = null;
    if (has("S")) {
      let s = Math.round(val("S") * U) + 0;
      if (Math.abs(val("S")) > 1e9) reject("SPINDLE_INVALID", "absurd spindle speed");
      if (s < 0) reject("SPINDLE_INVALID", "spindle speed must not be negative");
      if (s > lim.spindle) {
        if (!o.clamp) reject("SPINDLE_OVER_LIMIT", `S${val("S")} is above the spindle cap ${limits.maxSpindle}`);
        clampEvent("spindle", s, lim.spindle);
        s = lim.spindle;
      }
      st.speed = s;
      speedWord = s;
      maxSpindle = Math.max(maxSpindle, s);
    }
    if (b.m.includes("3")) {
      if (st.speed === null || st.speed <= 0) reject("SPINDLE_SPEED_MISSING", "M3 needs an S word greater than 0 earlier in this program (the controller would reuse whatever speed a previous job left)");
      out.push(`M3 S${fmt(st.speed!)}`);
      st.spindleOn = true;
    } else {
      if (speedWord !== null) out.push(`S${fmt(speedWord)}`);
      if (b.m.includes("5")) {
        out.push("M5");
        st.spindleOn = false;
      }
    }

    // 4. dwell
    if (has("P") && !dwell) reject("SYNTAX", "P word without G4");
    if (dwell) {
      if (axisWords.length > 0 || offsetWords.length > 0) reject("SYNTAX", "G4 takes only a P word");
      if (!has("P")) reject("SYNTAX", "G4 needs a P word (seconds)");
      const p = val("P");
      if (!(p >= 0) || p > o.maxDwell) reject("SYNTAX", `G4 P${p}: dwell must be between 0 and ${o.maxDwell} seconds`);
      const pu = Math.round(p * U);
      out.push(`G4 P${fmt(pu)}`);
      seconds += pu / U;
    }

    // 5. motion
    const mode = motionG ?? st.motion;
    if (motionG !== undefined) st.motion = motionG;
    const isArcMode = mode === "2" || mode === "3";
    const runs = axisWords.length > 0 || (isArcMode && (offsetWords.length > 0 || motionG !== undefined));
    if ((axisWords.length > 0 || offsetWords.length > 0) && mode === null) reject("SYNTAX", "axis words with no motion mode (G0/G1/G2/G3) in effect");
    if (runs && mode !== null) {
      if (!isArcMode && offsetWords.length > 0) reject("SYNTAX", `${offsetWords.join("/")} word on a straight move`);
      if (mode !== "0" && st.feed === null) reject("FEED_MISSING", "a cutting move needs an F word earlier in this program (the controller would reuse a stale feed)");
      moves++;
      const pos = st.pos;

      // endpoint of the move, absolute, exact
      const target: Record<Axis, number | null> = { x: pos.x, y: pos.y, z: pos.z };
      const given: Record<Axis, boolean> = { x: has("X"), y: has("Y"), z: has("Z") };
      for (const a of ["x", "y", "z"] as const) {
        if (!given[a]) continue;
        const v = toU(val(a.toUpperCase()));
        if (st.relative) {
          if (pos[a] === null) reject("POSITION_UNKNOWN", `relative ${a.toUpperCase()} move from an unknown position cannot be bounded: start with an absolute ${a.toUpperCase()} move`);
          target[a] = pos[a]! + v;
        } else target[a] = v;
      }
      if ((given.x || given.y || isArcMode) && pos.z === null) reject("POSITION_UNKNOWN", "XY motion before Z is known: start with an absolute Z move to a safe height");
      if (isArcMode && (pos.x === null || pos.y === null)) reject("POSITION_UNKNOWN", "an arc needs a known start position in X and Y");

      // Z: clamp or reject (also for helical arcs)
      if (given.z) {
        const z = target.z!;
        if (z < lim.zFloor) {
          if (!o.clamp) reject("Z_BELOW_FLOOR", `Z${z / U} is below the floor ${limits.zFloor}`);
          clampEvent("z", z, lim.zFloor);
          target.z = lim.zFloor;
        } else if (z > lim.zMax) {
          if (!o.clamp) reject("Z_ABOVE_MAX", `Z${z / U} is above the ceiling ${limits.zMax}`);
          clampEvent("z", z, lim.zMax);
          target.z = lim.zMax;
        }
      }

      const emit: string[] = [];
      let length = 0; // integer units
      if (!isArcMode) {
        // X and Y: clamp or reject. A straight line between two points inside the (convex) envelope stays inside it.
        for (const [a, [lo, hi]] of [["x", lim.x], ["y", lim.y]] as const) {
          if (!given[a]) continue;
          const v = target[a]!;
          if (v >= lo && v <= hi) continue;
          if (!o.clamp) reject("OUT_OF_BOUNDS", `${a.toUpperCase()}${v / U} is outside ${limits[a][0]}..${limits[a][1]}`);
          clampEvent(a, v, v < lo ? lo : hi);
          target[a] = v < lo ? lo : hi;
        }
        for (const a of ["x", "y", "z"] as const) if (given[a]) emit.push(`${a.toUpperCase()}${fmt(target[a]!)}`);
        const d = (a: Axis) => (given[a] && pos[a] !== null ? target[a]! - pos[a]! : 0);
        length = Math.hypot(d("x"), d("y"), d("z"));
      } else {
        if (has("K") || has("R")) reject("ARC_UNBOUNDED", `${has("R") ? "R-format" : "K (non-XY plane)"} arcs cannot be bounded and are not supported: use I and J`);
        if (!has("I") && !has("J")) reject("ARC_UNBOUNDED", "an arc needs an I or J offset");
        const sx = pos.x!;
        const sy = pos.y!;
        const tx = target.x!;
        const ty = target.y!;
        const I = toU(has("I") ? val("I") : 0);
        const J = toU(has("J") ? val("J") : 0);
        const cx = sx + I;
        const cy = sy + J;
        const rs = Math.hypot(I, J);
        const re = Math.hypot(tx - cx, ty - cy);
        if (rs === 0) reject("ARC_UNBOUNDED", "arc of radius zero");
        if (Math.abs(re - rs) > 100) reject("ARC_UNBOUNDED", `arc start and end radii differ by ${Math.abs(re - rs) / U} mm`);
        const ccw = mode === "3";
        const a0 = Math.atan2(sy - cy, sx - cx);
        const a1 = Math.atan2(ty - cy, tx - cx);
        let theta = tx === sx && ty === sy ? 2 * Math.PI : mod2pi(ccw ? a1 - a0 : a0 - a1);
        if (theta < 1e-6) theta = 2 * Math.PI; // the controller treats a vanishing sweep as a full circle
        const R = Math.max(rs, re);
        const pts: [number, number][] = [[sx, sy], [tx, ty]];
        const ext: [number, number][] = [[cx + R, cy], [cx, cy + R], [cx - R, cy], [cx, cy - R]];
        for (let k = 0; k < 4; k++) {
          const alpha = (k * Math.PI) / 2;
          const d = mod2pi(ccw ? alpha - a0 : a0 - alpha);
          if (d <= theta + 1e-9) pts.push(ext[k]!);
        }
        const tol = 0.5;
        for (const [px, py] of pts) {
          if (px < lim.x[0] - tol || px > lim.x[1] + tol || py < lim.y[0] - tol || py > lim.y[1] + tol) {
            reject("OUT_OF_BOUNDS", `the arc reaches X${(px / U).toFixed(4)} Y${(py / U).toFixed(4)}, outside the bed (arcs are never clamped)`);
          }
        }
        for (const [px, py] of pts) seen({ x: Math.round(px), y: Math.round(py), z: pos.z });
        emit.push(`X${fmt(tx)}`, `Y${fmt(ty)}`);
        if (given.z) emit.push(`Z${fmt(target.z!)}`);
        emit.push(`I${fmt(I)}`, `J${fmt(J)}`);
        const dz = given.z ? target.z! - pos.z! : 0;
        length = Math.hypot(theta * ((rs + re) / 2), dz);
      }

      // The spindle must be on whenever a move ends below the surface (a plunge or a cut with the bit stopped breaks it).
      const endZ = target.z!;
      if (!st.spindleOn && endZ < o.spindleBelowU) reject("SPINDLE_OFF_CUTTING", `move to Z${endZ / U} below the surface with the spindle off`);

      if (emit.length > 0 || isArcMode) out.push(`G${mode} ${emit.join(" ")}`);
      const mm = length / U;
      if (mode === "0") {
        rapid += mm;
        seconds += (mm / o.rapidRate) * 60;
      } else {
        cutting += mm;
        seconds += (mm / (st.feed! / U)) * 60;
      }
      st.pos = { x: target.x, y: target.y, z: target.z };
      seen(st.pos);
    }

    // 6. end of program
    if (b.m.includes("2") || b.m.includes("30")) {
      out.push(`M${b.m.includes("30") ? 30 : 2}`);
      st.ended = true;
      st.spindleOn = false;
    }
  }

  if (moves === 0) throw new GcodeError("EMPTY_PROGRAM", lastLine, "the program contains no motion");
  if (out.at(-1) !== "M2" && out.at(-1) !== "M30") out.push("M5");
  const result = [...PREAMBLE, ...out];
  const conv = (v: number | null) => (v === null ? null : v / U);
  const preview: Preview = {
    lines: result.length,
    bbox: any ? { min: bb.min.map(conv) as [number | null, number | null, number | null], max: bb.max.map(conv) as [number | null, number | null, number | null] } : null,
    pathLength: cutting + rapid,
    cuttingLength: cutting,
    rapidLength: rapid,
    estimatedSeconds: seconds,
    minZ: conv(minZ),
    maxFeed: maxFeed / U,
    maxSpindle: maxSpindle / U,
  };
  return { gcode: result.join("\n") + "\n", lines: result, report: { preview, clamps, warnings } };
}
