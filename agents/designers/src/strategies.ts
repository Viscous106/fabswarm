// designOnce: turn a draft into a layout that passes the verifier's own checks, or say it could not.
//
//   naive   one grid placement, wide spacing: always routes, wastes board
//   greedy  shelf packing, tried at growing spacing until the board routes (at most 6 tries)
//   llm     a language model proposes positions (see llm.ts), up to 3 tries with the errors fed back
//
// Everything that touches KiCad runs in the pinned pipeline image with no network, in `workdir` mounted at /work.
// The final local `verify` uses the exact hashes the paid verifier will use, so a result here is what the verifier
// will say, and the designer pays only for boards that already pass.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonicalBytes, hashBytes, hashJson, Report, type Address, type Draft, type Rules } from "@fabswarm/core";
import type { RunOptions, RunResult } from "@fabswarm/pipeline-client";
import { ask, checkPlacement, firstPrompt, MAX_TRIES, parseAnswer, type LlmConfig, type Sizes } from "./llm.ts";

export type Strategy = "naive" | "greedy" | "llm";
export const GREEDY_TRIES = 6;

export interface DesignOptions {
  runPipeline: (args: string[], opts: RunOptions) => Promise<RunResult>;
  image: string;
  jobId: number;
  designer: Address;
  llm?: LlmConfig;
  timeoutMs?: number; // per container, default 300000
}

export interface Designed {
  layoutPath: string;
  report: Report;
}

type Step = { ok: true; result: Designed } | { ok: false; why: string };

export async function designOnce(strategy: Strategy, draft: Draft, rules: Rules, workdir: string, o: DesignOptions): Promise<Designed | null> {
  if (strategy !== "naive" && strategy !== "greedy" && strategy !== "llm") throw new Error(`unknown strategy ${JSON.stringify(strategy)} (naive, greedy or llm)`);
  if (strategy === "llm" && !o.llm) throw new Error("the llm strategy needs an llm configuration (LLM_BASE_URL, LLM_MODEL)");
  await mkdir(workdir, { recursive: true });
  await Promise.all([writeFile(join(workdir, "draft.json"), canonicalBytes(draft)), writeFile(join(workdir, "rules.json"), canonicalBytes(rules))]);

  const px = async (args: string[]): Promise<RunResult> => {
    const r = await o.runPipeline(args, { mounts: [{ host: workdir, container: "/work" }], network: "none", image: o.image, timeoutMs: o.timeoutMs ?? 300_000 });
    if (r.timedOut) throw new Error(`pipeline ${args[0]} timed out`);
    return r;
  };
  const crash = (cmd: string, r: RunResult) => new Error(`pipeline ${cmd} failed (exit ${r.code}): ${r.stderr.slice(-400)}`);
  const text = (r: RunResult) => new TextDecoder().decode(r.stdout);
  let tries = 0;

  // build → route → verify of the placement already written to /work/placement.json.
  async function buildRouteVerify(): Promise<Step> {
    const n = ++tries;
    const out = `/work/try-${n}`;
    const b = await px(["build", "--draft", "/work/draft.json", "--rules", "/work/rules.json", "--placement", "/work/placement.json", "-o", out]);
    if (b.code !== 0) {
      if (strategy === "llm") return { ok: false, why: `The pipeline refused the placement (build exit ${b.code}): ${b.stderr.slice(-400)}` };
      throw crash("build", b);
    }
    const r = await px(["route", out]);
    if (r.code === 3 || r.code === 4) {
      let detail = "";
      try {
        detail = ` (${(JSON.parse(text(r)) as { unconnected: number }).unconnected} unconnected)`;
      } catch {
        // no usable output: the exit code says enough
      }
      return { ok: false, why: `The board was not routed${detail}; the router ${r.code === 3 ? "ran out of time" : "could not connect every pin"}. Leave more room between parts that share nets.` };
    }
    if (r.code !== 0) throw crash("route", r);

    const layoutPath = join(workdir, `try-${n}`, "board.kicad_pcb");
    const layoutHash = hashBytes(new Uint8Array(await readFile(layoutPath)));
    const v = await px([
      "verify", "--layout", `${out}/board.kicad_pcb`, "--draft", "/work/draft.json", "--rules", "/work/rules.json", "--image", o.image,
      "--job", String(o.jobId), "--designer", o.designer, "--layout-hash", layoutHash, "--draft-hash", hashJson(draft), "--rules-hash", hashJson(rules),
    ]);
    if (v.code !== 0) throw crash("verify", v);
    let report: Report;
    try {
      report = Report.parse(JSON.parse(text(v)));
    } catch {
      throw new Error("pipeline verify did not print a report");
    }
    if (!report.pass) return { ok: false, why: `The board fails the checks: ${JSON.stringify(report.checks)}` };
    return { ok: true, result: { layoutPath, report } };
  }

  if (strategy === "naive" || strategy === "greedy") {
    const first = rules.minClearance + 200;
    for (let k = 0; k < (strategy === "naive" ? 1 : GREEDY_TRIES); k++) {
      const gap = strategy === "greedy" ? [`--gap`, String(first + 100 * k)] : [];
      const p = await px(["place", "--strategy", strategy, "--draft", "/work/draft.json", "--rules", "/work/rules.json", ...gap, "-o", "/work/placement.json"]);
      if (p.code === 3) return null; // DOES_NOT_FIT: more room between parts only makes it bigger
      if (p.code !== 0) throw crash("place", p);
      const step = await buildRouteVerify();
      if (step.ok) return step.result;
    }
    return null;
  }

  // llm
  const s = await px(["sizes", "--draft", "/work/draft.json", "--rules", "/work/rules.json"]);
  if (s.code !== 0) throw crash("sizes", s);
  const sizes = JSON.parse(text(s)) as Sizes;
  const messages = firstPrompt(draft, rules, sizes);
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    const reply = await ask(o.llm!, messages);
    if (reply === null) continue; // the call failed, not the answer: ask again unchanged
    const feedback = await judge(reply);
    if (feedback === null) {
      const step = await buildRouteVerify();
      if (step.ok) return step.result;
      messages.push(...(reply ? [{ role: "assistant" as const, content: reply }] : []), { role: "user", content: `${step.why}\nReply with a corrected JSON placement only.` });
    } else {
      messages.push(...(reply ? [{ role: "assistant" as const, content: reply }] : []), { role: "user", content: feedback });
    }
  }
  return null;

  // The model's reply → written to placement.json when it is clean; otherwise the text to send back.
  async function judge(reply: string): Promise<string | null> {
    const parsed = parseAnswer(reply);
    if (!parsed.ok) return parsed.feedback;
    const problems = checkPlacement(parsed.placement, sizes, rules);
    if (problems.length > 0) return `The placement is not valid:\n- ${problems.join("\n- ")}\nReply with a corrected JSON placement only.`;
    await writeFile(join(workdir, "placement.json"), canonicalBytes(parsed.placement));
    return null;
  }
}
