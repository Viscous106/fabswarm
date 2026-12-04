import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { canonicalBytes } from "@fabswarm/core";
import { checkPlacement, Placement, type Sizes } from "../src/llm.ts";
import { designOnce } from "../src/strategies.ts";
import { argOf, fail, fakePipeline, ok } from "./fake.ts";
import { draft, rules } from "./fixtures.ts";

const sizes: Sizes = {
  v: 1, side: "B", margin: 180,
  parts: [
    { ref: "D1", fp: "LED_1206", x0: -170, y0: -100, w: 340, h: 200 },
    { ref: "J1", fp: "PinHeader_1x04_P2.54", x0: -130, y0: -130, w: 260, h: 1020 },
    { ref: "R1", fp: "R_1206", x0: -170, y0: -100, w: 340, h: 200 },
  ],
};
const part = (ref: string, x: number, y: number, over = {}) => ({ ref, x, y, rot: 0, side: "B", ...over });
// J1's courtyard is x 180..440, y 180..1200; R1's is x 470..810, y 180..380; D1's is x 470..810, y 500..700. The board is 990 x 1380.
const good = { v: 1, board: { width: 990, height: 1380 }, parts: [part("J1", 310, 310), part("R1", 640, 280), part("D1", 640, 600)] };
const answer = (o: unknown) => JSON.stringify(o);

const D1 = "0x00000000000000000000000000000000000000d1";
const dir = () => mkdtempSync(join(tmpdir(), "fabswarm-llm-"));
const sizesCall = () => ({ sizes: () => ok(JSON.stringify(sizes)) });

interface Req { url: string; init: RequestInit; body: { model: string; messages: { role: string; content: string }[]; response_format: unknown; temperature: number } }
function llmFetch(answers: (string | Response | Error)[]) {
  const requests: Req[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init: init ?? {}, body: JSON.parse(String(init?.body)) });
    const a = answers[requests.length - 1] ?? "";
    if (a instanceof Error) throw a;
    if (a instanceof Response) return a;
    return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: a } }] }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { f, requests };
}
const run = (answers: (string | Response | Error)[], over: Parameters<typeof fakePipeline>[0] = {}, opts: Parameters<typeof fakePipeline>[1] = {}) => {
  const p = fakePipeline({ ...sizesCall(), ...over }, opts);
  const llm = llmFetch(answers);
  const w = dir();
  const result = designOnce("llm", draft, rules, w, {
    runPipeline: p.run, image: "fabswarm-pipeline:test", jobId: 7, designer: D1,
    llm: { baseUrl: "http://llm.test/v1/", model: "test-model", apiKey: "sekret", fetch: llm.f },
  });
  return { p, llm, w, result };
};
const lastUser = (r: Req) => r.body.messages.at(-1)!.content;

describe("designOnce: llm", () => {
  test("asks for the part sizes, then builds, routes and verifies the model's valid placement", async () => {
    const { p, w, result } = run([answer(good)]);
    const r = await result;
    expect(p.calls.map((c) => c.cmd)).toEqual(["sizes", "build", "route", "verify"]);
    expect(p.of("sizes")[0]!.args).toEqual(["sizes", "--draft", "/work/draft.json", "--rules", "/work/rules.json"]);
    expect(p.of("build")[0]!.args).toEqual(["build", "--draft", "/work/draft.json", "--rules", "/work/rules.json", "--placement", "/work/placement.json", "-o", "/work/try-1"]);
    expect(new Uint8Array(readFileSync(join(w, "placement.json")))).toEqual(canonicalBytes(good));
    expect(r?.report.pass).toBe(true);
    expect(r?.layoutPath).toBe(join(w, "try-1", "board.kicad_pcb"));
  });

  test("the request is an OpenAI-style chat completion that carries everything the model needs to place the parts", async () => {
    const { llm, result } = run([answer(good)]);
    await result;
    const req = llm.requests[0]!;
    expect(req.url).toBe("http://llm.test/v1/chat/completions");
    expect(req.init.method).toBe("POST");
    expect(req.init.headers).toMatchObject({ authorization: "Bearer sekret", "content-type": "application/json" });
    expect(req.body).toMatchObject({ model: "test-model", response_format: { type: "json_object" }, temperature: 0 });
    const prompt = req.body.messages.map((m) => m.content).join("\n");
    for (const needle of ["J1", "R1", "D1", "VCC", "LED_A", "GND", "J1.1", "180", "1020", "6000", "4000", "PinHeader_1x04_P2.54"]) expect(prompt, needle).toContain(needle);
    expect(prompt).toMatch(/smallest|as small as possible/i);
  });

  test("with no api key there is no authorization header", async () => {
    const p = fakePipeline(sizesCall());
    const llm = llmFetch([answer(good)]);
    await designOnce("llm", draft, rules, dir(), { runPipeline: p.run, image: "i", jobId: 1, designer: D1, llm: { baseUrl: "http://x", model: "m", fetch: llm.f } });
    expect(JSON.stringify(llm.requests[0]!.init.headers).toLowerCase()).not.toContain("authorization");
  });

  test("an answer that is not JSON is retried, and the model is told so", async () => {
    const { llm, result } = run(["Sure! Here is my layout: J1 on the left", answer(good)]);
    expect((await result)?.report.pass).toBe(true);
    expect(llm.requests).toHaveLength(2);
    expect(lastUser(llm.requests[1]!)).toMatch(/not valid JSON/i);
    expect(llm.requests[1]!.body.messages.some((m) => m.role === "assistant" && m.content.includes("Sure!"))).toBe(true);
  });

  test("an answer wrapped in a markdown fence is accepted", async () => {
    const { result } = run(["```json\n" + answer(good) + "\n```"]);
    expect((await result)?.report.pass).toBe(true);
  });

  test("three bad answers in a row give up: null, three requests, nothing built", async () => {
    const { p, llm, result } = run(["nope", "{}", answer({ ...good, parts: [] })]);
    expect(await result).toBeNull();
    expect(llm.requests).toHaveLength(3);
    expect(p.of("build")).toHaveLength(0);
  });

  test.each([
    ["a rotation (only 0 is allowed)", { ...good, parts: [part("J1", 310, 310, { rot: 90 }), part("R1", 640, 280), part("D1", 640, 600)] }, /rot/],
    ["fractional coordinates", { ...good, parts: [part("J1", 310.5, 310), part("R1", 640, 280), part("D1", 640, 600)] }, /x/],
    ["a key that is not part of the format", { ...good, note: "hi" }, /note|unrecognized/i],
  ])("a placement with %s is refused before any container runs, and the model is told which field", async (_l, bad, message) => {
    const { p, llm, result } = run([answer(bad), answer(good)]);
    await result;
    expect(lastUser(llm.requests[1]!)).toMatch(message);
    expect(p.of("build")).toHaveLength(1); // only the corrected answer was built
  });

  test.each([
    ["overlapping courtyards", { ...good, parts: [part("J1", 310, 310), part("R1", 640, 280), part("D1", 640, 300)] }, /overlap.*(D1.*R1|R1.*D1)/i],
    ["a part too close to the board edge", { ...good, parts: [part("J1", 200, 310), part("R1", 640, 280), part("D1", 640, 600)] }, /J1.*margin|margin.*J1/i],
    ["a part outside the board", { ...good, board: { width: 700, height: 1380 } }, /margin|outside/i],
    ["a missing part", { ...good, parts: [part("J1", 310, 310), part("R1", 640, 280)] }, /D1/],
    ["a part placed twice", { ...good, parts: [part("J1", 310, 310), part("R1", 640, 280), part("D1", 640, 600), part("D1", 640, 700)] }, /twice|duplicate/i],
    ["a part that is not in the draft", { ...good, parts: [...good.parts, part("X9", 640, 700)] }, /X9/],
    ["a board bigger than the size limit", { ...good, board: { width: 7000, height: 1380 } }, /6000|limit/i],
    ["the wrong side of the board", { ...good, parts: [part("J1", 310, 310, { side: "F" }), part("R1", 640, 280), part("D1", 640, 600)] }, /side/i],
  ])("%s is refused before any container runs", async (_l, bad, message) => {
    const { p, llm, result } = run([answer(bad), answer(good)]);
    await result;
    expect(lastUser(llm.requests[1]!)).toMatch(message);
    expect(p.of("build")).toHaveLength(1);
  });

  test("a build error is sent back to the model, and the next try builds in a fresh directory", async () => {
    const { p, llm, result } = run([answer(good), answer(good)], { build: ({ n }) => (n === 1 ? fail(2, '{"error":"PLACEMENT_REFS","message":"D1 is placed twice"}') : undefined) });
    const r = await result;
    expect(lastUser(llm.requests[1]!)).toContain("PLACEMENT_REFS");
    expect(p.of("build").map((c) => argOf(c.args, "-o"))).toEqual(["/work/try-1", "/work/try-2"]);
    expect(r?.layoutPath).toMatch(/try-2[\\/]board\.kicad_pcb$/);
  });

  test("a board that does not route is sent back with the number of unconnected pins", async () => {
    const { llm, result } = run([answer(good), answer(good)], { route: ({ n }) => (n === 1 ? { code: 4, stdout: new TextEncoder().encode('{"routed":false,"unconnected":2,"timedOut":false}'), stderr: "", timedOut: false } : undefined) });
    await result;
    expect(lastUser(llm.requests[1]!)).toMatch(/not routed|unconnected/i);
    expect(lastUser(llm.requests[1]!)).toContain("2");
  });

  test("a board that fails the checks is sent back with the numbers", async () => {
    const { llm, result } = run([answer(good), answer(good)], {}, { pass: (n) => n === 2 });
    await result;
    expect(lastUser(llm.requests[1]!)).toMatch(/drcErrors/);
    expect(lastUser(llm.requests[1]!)).toContain("3");
  });

  test("an HTTP error or a dropped connection costs one try but does not stop the run", async () => {
    const { llm, result } = run([new Response("overloaded", { status: 529 }), new Error("ECONNRESET"), answer(good)]);
    expect((await result)?.report.pass).toBe(true);
    expect(llm.requests).toHaveLength(3);
  });

  test("the api key never reaches the logs, even when the endpoint echoes it back in an error", async () => {
    const lines: string[] = [];
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" "))));
    try {
      const { llm, result } = run([new Response("invalid api key sekret", { status: 401 }), new Error("ECONNRESET"), "not json", answer(good)]);
      await result;
      expect(llm.requests[0]!.init.headers).toMatchObject({ authorization: "Bearer sekret" }); // it is sent, as a header only
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.join(" | ")).not.toContain("sekret");
      for (const r of llm.requests) expect(r.url + JSON.stringify(r.body)).not.toContain("sekret");
    } finally {
      for (const sp of spies) sp.mockRestore();
    }
  });

  test("after a failed call the model is asked again with exactly the same conversation", async () => {
    const { llm, result } = run([new Response("overloaded", { status: 529 }), answer(good)]);
    await result;
    expect(llm.requests[1]!.body.messages).toEqual(llm.requests[0]!.body.messages);
  });

  test("a reply with no message at all is a bad answer, not a crash", async () => {
    const { result } = run([new Response(JSON.stringify({ choices: [] }), { status: 200 }), answer(good)]);
    expect((await result)?.report.pass).toBe(true);
  });

  test("without an llm configuration the strategy refuses to start", async () => {
    await expect(designOnce("llm", draft, rules, dir(), { runPipeline: fakePipeline().run, image: "i", jobId: 1, designer: D1 })).rejects.toThrow(/llm/i);
  });
});

describe("Placement and checkPlacement", () => {
  test("Placement accepts exactly the placement format `pcbpipe build` reads", () => {
    expect(Placement.safeParse(good).success).toBe(true);
    expect(Placement.safeParse({ ...good, v: 2 }).success).toBe(false);
    expect(Placement.safeParse({ ...good, board: { width: 0, height: 10 } }).success).toBe(false);
  });

  test("checkPlacement is happy with the good placement and lists every problem it can find otherwise", () => {
    expect(checkPlacement(good as never, sizes, rules)).toEqual([]);
    const bad = { ...good, parts: [part("J1", 200, 200), part("R1", 220, 200), part("D1", 640, 600)] } as never;
    expect(checkPlacement(bad, sizes, rules).length).toBeGreaterThanOrEqual(2);
  });

  test("courtyards that merely touch are not an overlap", () => {
    const touching = { ...good, parts: [part("J1", 310, 310), part("R1", 640, 280), part("D1", 640, 480)] } as never; // R1 ends at y 380, D1 starts at y 380
    expect(checkPlacement(touching, sizes, rules)).toEqual([]);
  });
});
