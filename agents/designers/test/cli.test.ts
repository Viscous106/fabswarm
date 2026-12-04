import { describe, expect, test } from "vitest";
import { CliError, parseCli } from "../src/cli.ts";

const KEY = `0x${"cd".repeat(32)}`;
const env = { PCBX_AGENT_KEY: KEY };

describe("parseCli", () => {
  test("naive and greedy need only a key", () => {
    for (const s of ["naive", "greedy"]) expect(parseCli(["--strategy", s], env)).toEqual({ strategy: s, key: KEY, apiUrl: "http://localhost:8787", image: "fabswarm-pipeline:dev", workDir: undefined, pollMs: 5000 });
  });

  test("llm takes its endpoint from the environment, and the api key is optional", () => {
    const c = parseCli(["--strategy", "llm"], { ...env, LLM_BASE_URL: "http://x/v1", LLM_MODEL: "m" });
    expect(c.llm).toEqual({ baseUrl: "http://x/v1", model: "m" });
    expect(parseCli(["--strategy", "llm"], { ...env, LLM_BASE_URL: "http://x/v1", LLM_MODEL: "m", LLM_API_KEY: "k" }).llm?.apiKey).toBe("k");
  });

  test("cost cap: llm defaults to 10 designs per hour, other strategies have none, and 0 turns it off", () => {
    const llmEnv = { ...env, LLM_BASE_URL: "http://x/v1", LLM_MODEL: "m" };
    expect(parseCli(["--strategy", "llm"], llmEnv).maxDesignsPerHour).toBe(10);
    expect(parseCli(["--strategy", "llm"], { ...llmEnv, PCBX_MAX_DESIGNS_PER_HOUR: "3" }).maxDesignsPerHour).toBe(3);
    expect(parseCli(["--strategy", "llm"], { ...llmEnv, PCBX_MAX_DESIGNS_PER_HOUR: "0" }).maxDesignsPerHour).toBeUndefined();
    expect(parseCli(["--strategy", "greedy"], env).maxDesignsPerHour).toBeUndefined();
    expect(parseCli(["--strategy", "greedy"], { ...env, PCBX_MAX_DESIGNS_PER_HOUR: "5" }).maxDesignsPerHour).toBe(5);
  });

  test("env overrides", () => {
    const c = parseCli(["--strategy", "naive"], { ...env, PCBX_API_URL: "http://a", PCBX_PIPELINE_IMAGE: "i:1", PCBX_WORK_DIR: "/w", PCBX_POLL_SECONDS: "0.5" });
    expect([c.apiUrl, c.image, c.workDir, c.pollMs]).toEqual(["http://a", "i:1", "/w", 500]);
  });

  test.each([
    ["no strategy", [], env, /--strategy/],
    ["an unknown strategy", ["--strategy", "psychic"], env, /--strategy/],
    ["no key", ["--strategy", "naive"], {}, /PCBX_AGENT_KEY/],
    ["a malformed key", ["--strategy", "naive"], { PCBX_AGENT_KEY: "0xabc" }, /PCBX_AGENT_KEY/],
    ["llm without an endpoint", ["--strategy", "llm"], env, /LLM_BASE_URL/],
    ["llm without a model", ["--strategy", "llm"], { ...env, LLM_BASE_URL: "http://x" }, /LLM_MODEL/],
    ["a zero poll interval", ["--strategy", "naive"], { ...env, PCBX_POLL_SECONDS: "0" }, /PCBX_POLL_SECONDS/],
    ["a fractional design cap", ["--strategy", "naive"], { ...env, PCBX_MAX_DESIGNS_PER_HOUR: "1.5" }, /PCBX_MAX_DESIGNS_PER_HOUR/],
    ["a negative design cap", ["--strategy", "naive"], { ...env, PCBX_MAX_DESIGNS_PER_HOUR: "-1" }, /PCBX_MAX_DESIGNS_PER_HOUR/],
    ["an unknown flag", ["--strategy", "naive", "--bogus"], env, /bogus/],
  ])("refuses %s", (_l, args, e, message) => {
    expect(() => parseCli(args, e)).toThrow(CliError);
    expect(() => parseCli(args, e)).toThrow(message);
  });
});
