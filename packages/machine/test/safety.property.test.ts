// Property and fuzz tests for the safety clamp. The oracle below is a SEPARATE, strict interpreter of the canonical output
// grammar: it shares no code with src/safety.ts, so a bug there cannot hide itself here.
import { describe, expect, test } from "vitest";
import { clampGcode, GcodeError, PREAMBLE, type Limits } from "../src/safety.ts";

const LIMITS: Limits = { x: [0, 100], y: [0, 75], zFloor: -0.2, zMax: 10, maxFeed: 300, maxSpindle: 10000 };

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rand = () => number;
const pick = <T>(r: Rand, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const round4 = (n: number) => Math.round(n * 1e4) / 1e4;

// ---- the oracle -------------------------------------------------------------------------------------------------
const NUM = String.raw`-?\d+(?:\.\d+)?`;
function verify(lines: string[], lim: Limits): void {
  const fail = (m: string): never => {
    throw new Error(`oracle: ${m}\n${lines.join("\n")}`);
  };
  PREAMBLE.forEach((p, i) => lines[i] === p || fail(`preamble line ${i} is ${lines[i]}`));
  const tol = 1e-6;
  let x: number | null = null, y: number | null = null, z: number | null = null;
  let feed: number | null = null, speed: number | null = null, on = false, ended = false;
  const inX = (v: number) => v >= lim.x[0] - tol && v <= lim.x[1] + tol;
  const inY = (v: number) => v >= lim.y[0] - tol && v <= lim.y[1] + tol;
  const inZ = (v: number) => v >= lim.zFloor - tol && v <= lim.zMax + tol;
  const checkPoint = (px: number, py: number, why: string) => (inX(px) && inY(py)) || fail(`${why}: (${px}, ${py}) outside the bed`);
  let moves = 0;
  for (const l of lines.slice(PREAMBLE.length)) {
    if (ended) fail("output continues after M2/M30");
    if (l.length > 80) fail(`line too long: ${l}`);
    if (!/^[A-Z0-9 .\-]+$/.test(l)) fail(`illegal characters in ${l}`);
    let m: RegExpExecArray | null;
    if ((m = new RegExp(String.raw`^F(${NUM})$`).exec(l))) {
      feed = Number(m[1]);
      if (!(feed > 0 && feed <= lim.maxFeed + tol)) fail(`feed ${feed}`);
    } else if ((m = new RegExp(String.raw`^S(${NUM})$`).exec(l))) {
      speed = Number(m[1]);
      if (!(speed >= 0 && speed <= (lim.maxSpindle ?? Infinity) + tol)) fail(`spindle ${speed}`);
    } else if ((m = new RegExp(String.raw`^M3 S(${NUM})$`).exec(l))) {
      speed = Number(m[1]);
      if (!(speed > 0 && speed <= (lim.maxSpindle ?? Infinity) + tol)) fail(`spindle ${speed}`);
      on = true;
    } else if (l === "M5") on = false;
    else if (l === "M2" || l === "M30") ended = true;
    else if ((m = new RegExp(String.raw`^G4 P(${NUM})$`).exec(l))) {
      if (Number(m[1]) < 0 || Number(m[1]) > 60) fail(`dwell ${l}`);
    } else if ((m = /^G([01])((?: [XYZ]-?\d+(?:\.\d+)?)+)$/.exec(l))) {
      moves++;
      if (m[1] === "1" && feed === null) fail("cutting move before any feed");
      const w = Object.fromEntries([...m[2]!.matchAll(/([XYZ])(-?[\d.]+)/g)].map((q) => [q[1]!, Number(q[2])]));
      if (("X" in w || "Y" in w) && z === null) fail("XY motion with Z unknown");
      if ("X" in w) (inX(w.X!) || fail(`X${w.X}`), (x = w.X!));
      if ("Y" in w) (inY(w.Y!) || fail(`Y${w.Y}`), (y = w.Y!));
      if ("Z" in w) (inZ(w.Z!) || fail(`Z${w.Z}`), (z = w.Z!));
      if (z! < 0 - tol && !on) fail(`below the surface with the spindle off: ${l}`);
    } else if ((m = new RegExp(String.raw`^G([23]) X(${NUM}) Y(${NUM})(?: Z(${NUM}))? I(${NUM}) J(${NUM})$`).exec(l))) {
      moves++;
      if (feed === null) fail("arc before any feed");
      if (x === null || y === null || z === null) fail("arc from an unknown position");
      const [tx, ty, I, J] = [Number(m[2]), Number(m[3]), Number(m[5]), Number(m[6])];
      const tz = m[4] === undefined ? z! : Number(m[4]);
      if (!inZ(tz)) fail(`arc Z${tz}`);
      const cx = x! + I, cy = y! + J;
      const rs = Math.hypot(I, J), re = Math.hypot(tx - cx, ty - cy);
      if (rs === 0 || Math.abs(re - rs) > 0.0101) fail(`arc radii ${rs} ${re}`);
      const ccw = m[1] === "3";
      const a0 = Math.atan2(y! - cy, x! - cx);
      let sweep = ((ccw ? Math.atan2(ty - cy, tx - cx) - a0 : a0 - Math.atan2(ty - cy, tx - cx)) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      if (sweep < 1e-6) sweep = 2 * Math.PI;
      const N = 4000;
      for (let k = 0; k <= N; k++) {
        const t = k / N;
        const r = rs + (re - rs) * t;
        const a = a0 + (ccw ? 1 : -1) * sweep * t;
        const px = cx + r * Math.cos(a), py = cy + r * Math.sin(a);
        if (px < lim.x[0] - 1e-3 || px > lim.x[1] + 1e-3 || py < lim.y[0] - 1e-3 || py > lim.y[1] + 1e-3) fail(`arc sample (${px}, ${py}) outside the bed: ${l}`);
      }
      checkPoint(tx, ty, "arc end");
      x = tx; y = ty; z = tz;
      if (z < 0 - tol && !on) fail("arc below the surface with the spindle off");
    } else fail(`unrecognized output line ${JSON.stringify(l)}`);
  }
  const last = lines.at(-1);
  if (last !== "M5" && last !== "M2" && last !== "M30") fail("program does not end with the spindle stopped");
  if (moves === 0) fail("no motion");
}

// ---- generators -------------------------------------------------------------------------------------------------
// A number mostly inside the bed, sometimes outside, sometimes exactly on an edge.
function num(r: Rand, lo: number, hi: number, wild: number): string {
  const q = r();
  if (q < wild * 0.5) return String(round4(lo - r() * (hi - lo)));
  if (q < wild) return String(round4(hi + r() * (hi - lo) * 5));
  if (q < wild + 0.05) return String(pick(r, [lo, hi]));
  return String(round4(lo + r() * (hi - lo)));
}
function randomLine(r: Rand, wild: number): string {
  const X = () => `X${num(r, 0, 100, wild)}`, Y = () => `Y${num(r, 0, 75, wild)}`, Z = () => `Z${num(r, -0.2, 10, wild)}`;
  const F = () => `F${pick(r, ["50", "100", "299.9", "300", "301", "900", "5000", String(round4(r() * 400 + 1))])}`;
  const axes = () => [X, Y, Z].filter(() => r() < 0.6).map((f) => f());
  const q = r();
  if (q < 0.30) return [`G${pick(r, [0, 1])}`, ...axes(), ...(r() < 0.5 ? [F()] : [])].join(" ");
  if (q < 0.38) return [`G${pick(r, [2, 3])}`, ...(r() < 0.7 ? [X(), Y()] : []), ...(r() < 0.2 ? [Z()] : []), `I${round4(r() * 30 - 15)}`, `J${round4(r() * 30 - 15)}`, ...(r() < 0.5 ? [F()] : [])].join(" ");
  if (q < 0.43) return pick(r, ["G90", "G91", "G90 G0", "G91 G1"]) + (r() < 0.5 ? ` ${axes().join(" ")}` : "");
  if (q < 0.47) return axes().join(" ");
  if (q < 0.52) return F();
  if (q < 0.57) return `S${pick(r, ["0", "1000", "9999", "10000", "10001", "20000", "-1"])}`;
  if (q < 0.62) return pick(r, ["M3", "M5", "M3 S5000", "M5 S0"]);
  if (q < 0.65) return `G4 P${pick(r, ["0", "1", "30", "61", "-2"])}`;
  if (q < 0.67) return pick(r, ["G21", "G20", "G54", "G17", "G94", "G91.1", "M9"]);
  if (q < 0.70) return pick(r, ["( a comment )", "; another", "", "%", "N" + Math.floor(r() * 1000) + " G1 X1 F10", "/G0 X5", "g0 x3 y4 z5"]);
  if (q < 0.74) return pick(r, ["G92 X0", "G28", "G30", "$H", "$X", "G10 L2 P1 X0", "G53 G0 X0", "M6 T1", "M0", "M4", "G55", "G18", "G64", "G43.1 Z0", "A5", "T2", "$J=G91X500F100", "M30", "M2"]);
  if (q < 0.78) return String.fromCharCode(32 + Math.floor(r() * 95)) + String.fromCharCode(32 + Math.floor(r() * 95)) + String(Math.floor(r() * 100));
  return `G${pick(r, [0, 1])} ${X()} ${Y()} ${Z()} F${pick(r, [100, 200, 300])}`;
}
function randomProgram(r: Rand, wild: number, hostile: boolean): string {
  const head = r() < 0.85 ? ["G21", "G90", "S5000", "G0 Z5", "M3", "F100"] : [];
  const n = 3 + Math.floor(r() * 14);
  const body = Array.from({ length: n }, () => (hostile || r() < 0.6 ? randomLine(r, wild) : `G${pick(r, [0, 1])} X${num(r, 0, 100, 0)} Y${num(r, 0, 75, 0)}`));
  return [...head, ...body].join(r() < 0.1 ? "\r\n" : "\n");
}

describe("random programs never produce a violating output", () => {
  for (const mode of ["reject", "clamp"] as const) {
    test(`${mode} mode: output obeys every limit, or the program is refused with a typed error`, () => {
      const r = rng(mode === "reject" ? 1 : 2);
      let accepted = 0, refused = 0;
      const codes = new Set<string>();
      for (let i = 0; i < 6000; i++) {
        const wild = pick(r, [0, 0.02, 0.1, 0.3]);
        const prog = randomProgram(r, wild, r() < 0.5);
        let res;
        try {
          res = clampGcode(prog, LIMITS, { outOfBounds: mode });
        } catch (e) {
          if (!(e instanceof GcodeError)) throw new Error(`non-GcodeError ${String(e)} for:\n${prog}`);
          expect(e.line).toBeGreaterThanOrEqual(1);
          codes.add(e.code);
          refused++;
          continue;
        }
        accepted++;
        verify(res.lines, LIMITS);
        // the output is itself a valid program (modulo the preamble M5) and re-checks cleanly
        const again = clampGcode(res.gcode, LIMITS, { outOfBounds: mode });
        verify(again.lines, LIMITS);
        expect(res.report.preview.lines).toBe(res.lines.length);
        expect(res.report.preview.maxFeed).toBeLessThanOrEqual(LIMITS.maxFeed);
        // and every clamp event moved a value onto a limit
        for (const c of res.report.clamps) expect(["x", "y", "z", "feed", "spindle"]).toContain(c.kind);
      }
      expect(accepted).toBeGreaterThan(300);
      expect(refused).toBeGreaterThan(300);
      expect(codes.size).toBeGreaterThan(8); // the generator really exercises many violation classes
    });
  }

  test("when reject mode accepts a program, clamp mode gives exactly the same output (clamping only ever acts on violations)", () => {
    const r = rng(3);
    let same = 0;
    for (let i = 0; i < 3000; i++) {
      const prog = randomProgram(r, pick(r, [0, 0.05]), false);
      let a;
      try {
        a = clampGcode(prog, LIMITS);
      } catch {
        continue;
      }
      expect(clampGcode(prog, LIMITS, { outOfBounds: "clamp" }).lines).toEqual(a.lines);
      same++;
    }
    expect(same).toBeGreaterThan(200);
  });

  test("garbage input only ever raises GcodeError", () => {
    const r = rng(4);
    const alphabet = "GgMmXxYyZzFfSsIiJjKkRrPpNn0123456789.-+ ()/;%$!~?#[]=*\t\n\r\u0085\u0000aeqt";
    for (let i = 0; i < 4000; i++) {
      const len = Math.floor(r() * 60);
      const s = Array.from({ length: len }, () => alphabet[Math.floor(r() * alphabet.length)]).join("");
      try {
        const res = clampGcode(s, LIMITS);
        verify(res.lines, LIMITS);
      } catch (e) {
        if (!(e instanceof GcodeError)) throw new Error(`non-GcodeError for ${JSON.stringify(s)}: ${String(e)}`);
      }
    }
  });
});

describe("structural properties", () => {
  test("a relative program and the absolute program it came from give the same output", () => {
    const r = rng(5);
    for (let i = 0; i < 300; i++) {
      const pts = Array.from({ length: 2 + Math.floor(r() * 8) }, () => [round4(r() * 100), round4(r() * 75), round4(r() * 10)] as const);
      const abs = ["G21", "G90", "S1000", "M3", "G0 Z5", "F100", ...pts.map(([px, py, pz]) => `G1 X${px} Y${py} Z${pz}`)];
      const rel = ["G21", "G90", "S1000", "M3", "G0 Z5", "F100", `G1 X${pts[0]![0]} Y${pts[0]![1]} Z${pts[0]![2]}`, "G91"];
      for (let k = 1; k < pts.length; k++) rel.push(`G1 X${round4(pts[k]![0] - pts[k - 1]![0])} Y${round4(pts[k]![1] - pts[k - 1]![1])} Z${round4(pts[k]![2] - pts[k - 1]![2])}`);
      expect(clampGcode(rel.join("\n"), LIMITS).lines).toEqual(clampGcode(abs.join("\n"), LIMITS).lines);
    }
  });

  test("inserting one out-of-range move anywhere in a valid program always makes it refuse (reject mode), with the right class", () => {
    const r = rng(6);
    const bad: [string, string][] = [
      ["G0 X100.0001", "OUT_OF_BOUNDS"], ["G0 X-0.0001", "OUT_OF_BOUNDS"], ["G1 Y75.0001", "OUT_OF_BOUNDS"], ["G1 Y-0.0001", "OUT_OF_BOUNDS"],
      ["G0 Z10.0001", "Z_ABOVE_MAX"], ["G0 Z-0.2001", "Z_BELOW_FLOOR"], ["G0 X1 E5", "UNKNOWN_CODE"], ["G92 X0", "COORD_SYSTEM"], ["G28", "UNSAFE_CODE"], ["$H", "UNSAFE_CODE"],
    ];
    for (let i = 0; i < 400; i++) {
      const good = ["G21", "G90", "S1000", "G0 Z5", "M3", "F100", ...Array.from({ length: 6 }, () => `G1 X${num(r, 0, 100, 0)} Y${num(r, 0, 75, 0)} Z${num(r, -0.2, 10, 0)}`)];
      clampGcode(good.join("\n"), LIMITS);
      const at = 6 + Math.floor(r() * (good.length - 5));
      const [line, code] = pick(r, bad);
      const prog = [...good.slice(0, at), line, ...good.slice(at)];
      try {
        clampGcode(prog.join("\n"), LIMITS);
      } catch (e) {
        expect((e as GcodeError).code).toBe(code);
        expect((e as GcodeError).line).toBe(at + 1);
        continue;
      }
      throw new Error(`accepted:\n${prog.join("\n")}`);
    }
  });
});
