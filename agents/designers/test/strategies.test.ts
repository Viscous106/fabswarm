import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { canonicalBytes, hashBytes, hashJson } from "@fabswarm/core";
import { draft, rules } from "./fixtures.ts";
import { designOnce } from "../src/strategies.ts";
import { argOf, fail, fakePipeline, ok } from "./fake.ts";

const D1 = "0x00000000000000000000000000000000000000d1";
const dir = () => mkdtempSync(join(tmpdir(), "fabswarm-design-"));
const base = (p: ReturnType<typeof fakePipeline>, extra = {}) => ({ runPipeline: p.run, image: "fabswarm-pipeline:test", jobId: 7, designer: D1 as `0x${string}`, ...extra });
const gaps = (p: ReturnType<typeof fakePipeline>) => p.of("place").map((c) => Number(argOf(c.args, "--gap")));

describe("designOnce: naive", () => {
  test("places, builds, routes and verifies once, offline, and returns the layout with its report", async () => {
    const p = fakePipeline();
    const w = dir();
    const r = await designOnce("naive", draft, rules, w, base(p));
    expect(p.calls.map((c) => c.cmd)).toEqual(["place", "build", "route", "verify"]);
    expect(p.of("place")[0]!.args).toEqual(["place", "--strategy", "naive", "--draft", "/work/draft.json", "--rules", "/work/rules.json", "-o", "/work/placement.json"]);
    expect(p.of("build")[0]!.args).toEqual(["build", "--draft", "/work/draft.json", "--rules", "/work/rules.json", "--placement", "/work/placement.json", "-o", "/work/try-1"]);
    expect(p.of("route")[0]!.args).toEqual(["route", "/work/try-1"]);
    expect(r?.layoutPath).toBe(join(w, "try-1", "board.kicad_pcb"));
    expect(r?.report.pass).toBe(true);
    for (const c of p.calls) {
      expect(c.opts.network).toBe("none");
      expect(c.opts.image).toBe("fabswarm-pipeline:test");
      expect(c.opts.mounts).toEqual([{ host: w, container: "/work" }]);
    }
  });

  test("the draft and rules go into the work directory as canonical bytes", async () => {
    const w = dir();
    await designOnce("naive", draft, rules, w, base(fakePipeline()));
    expect(new Uint8Array(readFileSync(join(w, "draft.json")))).toEqual(canonicalBytes(draft));
    expect(new Uint8Array(readFileSync(join(w, "rules.json")))).toEqual(canonicalBytes(rules));
  });

  test("the local check names the exact hashes the paid verifier will use", async () => {
    const p = fakePipeline();
    const w = dir();
    const r = await designOnce("naive", draft, rules, w, base(p));
    const v = p.of("verify")[0]!.args;
    expect(argOf(v, "--layout")).toBe("/work/try-1/board.kicad_pcb");
    expect(argOf(v, "--layout-hash")).toBe(hashBytes(new Uint8Array(readFileSync(r!.layoutPath))));
    expect(argOf(v, "--draft-hash")).toBe(hashJson(draft));
    expect(argOf(v, "--rules-hash")).toBe(hashJson(rules));
    expect([argOf(v, "--job"), argOf(v, "--designer"), argOf(v, "--image")]).toEqual(["7", D1, "fabswarm-pipeline:test"]);
  });

  test("a board that does not route, or fails its checks, is not a result", async () => {
    expect(await designOnce("naive", draft, rules, dir(), base(fakePipeline({ route: () => fail(4) })))).toBeNull();
    expect(await designOnce("naive", draft, rules, dir(), base(fakePipeline({}, { pass: () => false })))).toBeNull();
  });
});

describe("designOnce: greedy", () => {
  test("starts with the smallest gap (minClearance + 2 mm) and widens it by 1 mm until the board routes", async () => {
    const p = fakePipeline({ route: ({ n }) => (n < 3 ? fail(4) : undefined) });
    const r = await designOnce("greedy", draft, rules, dir(), base(p));
    expect(gaps(p)).toEqual([240, 340, 440]);
    expect(r?.layoutPath).toMatch(/try-3[\\/]board\.kicad_pcb$/);
    expect(p.of("verify")).toHaveLength(1); // only the board that routed is checked
  });

  test("a board that routes but fails its checks counts as a failed try", async () => {
    const p = fakePipeline({}, { pass: (n) => n === 2 });
    const r = await designOnce("greedy", draft, rules, dir(), base(p));
    expect(gaps(p)).toEqual([240, 340]);
    expect(r?.report.pass).toBe(true);
  });

  test("gives up after 6 tries", async () => {
    const p = fakePipeline({ route: () => fail(4) });
    expect(await designOnce("greedy", draft, rules, dir(), base(p))).toBeNull();
    expect(gaps(p)).toEqual([240, 340, 440, 540, 640, 740]);
  });

  test("when no placement fits the size limits (exit 3), a wider gap cannot help: it stops at once", async () => {
    const p = fakePipeline({ place: () => fail(3, '{"error":"DOES_NOT_FIT"}') });
    expect(await designOnce("greedy", draft, rules, dir(), base(p))).toBeNull();
    expect(p.of("place")).toHaveLength(1);
  });
});

describe("designOnce: pipeline trouble is an error, not a silent null", () => {
  test("a crashing command throws with its name and what it said", async () => {
    const p = fakePipeline({ build: () => fail(2, '{"error":"UNKNOWN_FOOTPRINT"}') });
    await expect(designOnce("naive", draft, rules, dir(), base(p))).rejects.toThrow(/build failed.*UNKNOWN_FOOTPRINT/s);
  });

  test("a container that had to be killed for taking too long throws", async () => {
    const p = fakePipeline({ route: () => ({ code: null, stdout: new Uint8Array(), stderr: "", timedOut: true }) });
    await expect(designOnce("naive", draft, rules, dir(), base(p))).rejects.toThrow(/route timed out/);
  });

  test("a verify that prints something that is not a report throws", async () => {
    const p = fakePipeline({ verify: () => ok("garbage") });
    await expect(designOnce("naive", draft, rules, dir(), base(p))).rejects.toThrow(/verify/);
  });

  test("route running out of its own time (exit 3) is a failed try, like not routing", async () => {
    const p = fakePipeline({ route: () => fail(3) });
    expect(await designOnce("naive", draft, rules, dir(), base(p))).toBeNull();
  });

  test("an unknown strategy is refused", async () => {
    await expect(designOnce("psychic" as never, draft, rules, dir(), base(fakePipeline()))).rejects.toThrow(/strategy/);
  });
});
