// The whole phase-1 market, in one process, with the REAL pipeline image doing every KiCad step:
//   client posts a job → three designers (naive, greedy, scripted-LLM) design, commit, reveal and pay the verifier →
//   the smallest passing board wins the bounty → the client agent asks both manufacturers for a quote, recomputes each
//   from the published rate card, REFUSES the cheater and pays the honest mill → the mill exports Gerbers and finishes.
// Only the clock (deadlines) and the LLM (a scripted answer instead of a model) are stand-ins.
//
//   PCBX_DOCKER=1 pnpm e2e         needs Docker and the image: bash pipeline/test.sh builds fabswarm-pipeline:dev
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { makeApi, OPERATOR } from "@fabswarm/api/testing";
import seedFile from "@fabswarm/api/seed" with { type: "json" };
import { commitLayout, createCtx, getQuotes, payAndPrint, postJob, requestVerification, revealLayout, type KitCtx } from "@fabswarm/agent-kit";
import { designOnce, type Strategy } from "@fabswarm/designers";
import { Draft, HttpFiles, HttpJobBoard, HttpRegistry, LedgerVerifier, orderOf, price, RateCard, Report, Rules, type Address, type Hex } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { createManufacturer } from "@fabswarm/manufacturer";
import { runPipeline } from "@fabswarm/pipeline-client";
import { generateEnv, parseActors, parseEnv } from "@fabswarm/scripts/keys";
import { seed } from "@fabswarm/scripts/seed";
import { createVerifierApp } from "@fabswarm/verifier";

const IMAGE = process.env.PCBX_PIPELINE_IMAGE ?? "fabswarm-pipeline:dev";
const API = "http://api.test";
const BOUNTY = 300_000_000;
const FEE = 10_000_000;
const dirs: string[] = [];
const tmp = (p: string) => (dirs.push(mkdtempSync(join(tmpdir(), p))), dirs.at(-1)!);
afterAll(async () => {
  const { rmSync } = await import("node:fs");
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// A stand-in for a language model: packs the largest part in a first column and the rest stacked in a second one.
// It reads the part sizes and the margin out of the prompt, exactly what a real model would be given.
function scriptedLlm(): typeof fetch {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    const prompt = (JSON.parse(String(init?.body)) as { messages: { content: string }[] }).messages.map((m) => m.content).join("\n");
    const parts = JSON.parse(prompt.split("\n").find((l) => l.startsWith("[{"))!) as { ref: string; x0: number; y0: number; w: number; h: number }[];
    const margin = Number(/at least (\d+) away/.exec(prompt)![1]);
    const gap = 300;
    const [first, ...rest] = [...parts].sort((a, b) => b.h - a.h || a.ref.localeCompare(b.ref));
    const col2 = margin + first!.w + gap;
    const placed = [{ ref: first!.ref, x: margin - first!.x0, y: margin - first!.y0, rot: 0, side: "B" }];
    let top = margin;
    for (const p of rest) {
      placed.push({ ref: p.ref, x: col2 - p.x0, y: top - p.y0, rot: 0, side: "B" });
      top += p.h + gap;
    }
    const width = col2 + Math.max(...rest.map((p) => p.w)) + margin;
    const height = Math.max(margin + first!.h, top - gap) + margin;
    const placement = { v: 1, board: { width, height }, parts: placed };
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(placement) } }] }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

describe.skipIf(!process.env.PCBX_DOCKER)("the whole market with the real pipeline", () => {
  test("posts, competes, verifies, refuses the cheater, pays the honest mill and prints", async () => {
    const actors = parseActors(parseEnv(generateEnv()), "fabswarm.eth");
    const by = (id: string) => actors.find((a) => a.id === id)!;
    const api = makeApi({ t0: 1000, verifier: by("verifier").address });
    api.registry.seed(seedFile.records);
    await seed({ apiUrl: API, token: OPERATOR, actors, fetch: api.fetch, log: () => {} });

    const files = new HttpFiles(API, api.fetch);
    const board = new HttpJobBoard(API, api.fetch);
    const registry = new HttpRegistry(API, api.fetch);
    const ledgerVerifier = new LedgerVerifier(API, api.fetch);

    const verifier = createVerifierApp({
      board, registry, files, paymentVerifier: ledgerVerifier, claims: new MemoryClaims(), address: by("verifier").address, name: "verifier.fabswarm.eth",
      image: IMAGE, runPipeline, now: () => api.clock.t, workDir: tmp("fabswarm-e2e-verify-"),
    });
    const mfr = (name: "mill.fabswarm.eth" | "sim.fabswarm.eth", id: "mill" | "sim", cheat: number) =>
      createManufacturer({ name, address: by(id).address, cheat, simulate: true, printSeconds: 0 }, {
        board, registry, files, paymentVerifier: ledgerVerifier, claims: new MemoryClaims(), runPipeline, image: IMAGE, sleep: async () => {}, workDir: tmp("fabswarm-e2e-print-"),
      });
    const mill = mfr("mill.fabswarm.eth", "mill", 1);
    const sim = mfr("sim.fabswarm.eth", "sim", 1.4);

    const apps: Record<string, { request: (url: string, init?: RequestInit) => Response | Promise<Response> }> = {
      [API]: { request: (u, i) => api.fetch(u, i) }, "http://localhost:8791": mill.app, "http://localhost:8792": sim.app, "http://localhost:8788": verifier,
    };
    const routed = ((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const app = apps[new URL(url).origin];
      if (!app) throw new TypeError(`nothing listens at ${url}`);
      return app.request(url, init);
    }) as typeof fetch;
    const ctxOf = (id: string): KitCtx => createCtx({ apiUrl: API, key: by(id).key, home: tmp(`fabswarm-e2e-${id}-`), fetch: routed, now: () => api.clock.t });

    // ---- the client posts the job (the draft pins the library the verifier will check against)
    const client = ctxOf("client");
    const library = (await registry.getText("fabswarm.eth", "eth.fabswarm.library")) as Hex;
    const draft = Draft.parse({
      v: 1, title: "Sensor breakout", library,
      parts: [{ ref: "J1", fp: "PinHeader_1x04_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "D1", fp: "LED_1206" }],
      nets: [{ name: "VCC", pins: ["J1.1", "R1.1"] }, { name: "LED_A", pins: ["R1.2", "D1.1"] }, { name: "GND", pins: ["J1.4", "D1.2"] }],
      limits: { maxWidth: 6000, maxHeight: 4000 },
    });
    const { jobId, rules } = await postJob(client, draft, BOUNTY, { commitMin: 1, revealMin: 1, scoreMin: 1 });

    // ---- three designers work in parallel, commit before the deadline
    const designers: { id: "d1" | "d2" | "d3"; strategy: Strategy }[] = [{ id: "d1", strategy: "naive" }, { id: "d2", strategy: "greedy" }, { id: "d3", strategy: "llm" }];
    const ctxs = new Map(designers.map((d) => [d.id, ctxOf(d.id)]));
    const designed = await Promise.all(
      designers.map(async (d) => {
        const r = await designOnce(d.strategy, draft, rules, tmp(`fabswarm-e2e-${d.id}-work-`), {
          runPipeline, image: IMAGE, jobId, designer: by(d.id).address, llm: { baseUrl: "http://llm.test/v1", model: "scripted", fetch: scriptedLlm() },
        });
        expect(r, `${d.id} (${d.strategy}) found a passing layout`).not.toBeNull();
        await commitLayout(ctxs.get(d.id)!, jobId, r!.layoutPath);
        return [d.id, r!] as const;
      }),
    );
    const localArea = new Map(designed.map(([id, r]) => [id, r.report.features.areaMm2]));
    expect((await board.getJob(jobId)).commits).toHaveLength(3);

    // ---- reveal, then each designer pays the verifier and is scored by the real pipeline
    api.clock.t = 1061;
    for (const d of designers) await revealLayout(ctxs.get(d.id)!, jobId);
    for (const d of designers) {
      const { report } = await requestVerification(ctxs.get(d.id)!, jobId);
      expect(report.pass, d.id).toBe(true);
      expect(report.features.areaMm2, `${d.id}: the paid verdict equals the designer's own local check`).toBe(localArea.get(d.id));
      expect(Report.safeParse(report).success).toBe(true);
    }

    // ---- the smallest passing board wins the bounty
    api.clock.t = 1181;
    const { winner } = await board.finalize({ jobId, caller: client.account.address.toLowerCase() as Address });
    const job = await board.getJob(jobId);
    const smallest = Math.min(...job.scores.filter((s) => s.pass).map((s) => s.areaMm2));
    expect(job.scores).toHaveLength(3);
    expect(job.scores.find((s) => s.designer === winner)?.areaMm2).toBe(smallest);
    expect(job.state).toBe("Finalized");

    // ---- the client recomputes both quotes: the cheater is the CHEAPEST and is refused.
    // The expected prices come from the winner's REAL report and each manufacturer's published rate card.
    const won = job.scores.find((x) => x.designer === winner)!;
    const winnerReport = Report.parse(JSON.parse(new TextDecoder().decode(await files.get(won.reportHash))));
    const card = async (name: string) => RateCard.parse(JSON.parse((await registry.getText(name, "eth.fabswarm.pcb.ratecard"))!));
    // The order is the job's own draft and the rules its rules file, both fetched by hash, as the client agent does.
    const ctx = {
      order: orderOf(Draft.parse(JSON.parse(new TextDecoder().decode(await files.get(job.draftHash))))),
      rules: Rules.parse(JSON.parse(new TextDecoder().decode(await files.get(job.rulesHash)))),
    };
    const MILL_PRICE = price(await card("mill.fabswarm.eth"), winnerReport.features, ctx).total;
    const SIM_HONEST = price(await card("sim.fabswarm.eth"), winnerReport.features, ctx).total;
    const quotes = await getQuotes(client, jobId);
    const q = (name: string) => quotes.find((x) => x.manufacturer === name)!;
    expect(q("mill.fabswarm.eth").verdict).toMatchObject({ ok: true, expected: MILL_PRICE });
    expect(q("sim.fabswarm.eth").verdict).toMatchObject({ ok: false, reasons: ["AMOUNT"], expected: SIM_HONEST });
    expect(q("sim.fabswarm.eth").amount).toBe(String(Math.round(SIM_HONEST * 1.4)));
    expect(Number(q("sim.fabswarm.eth").amount)).toBeLessThan(Number(q("mill.fabswarm.eth").amount));
    await expect(payAndPrint(client, jobId, "sim.fabswarm.eth")).rejects.toThrow(/unverified quote/);

    console.log(
      `e2e: areas ${job.scores.map((x) => `${x.areaMm2}mm2`).join(", ")}; winner ${won.areaMm2}mm2; mill quoted ${q("mill.fabswarm.eth").amount}, sim quoted ${q("sim.fabswarm.eth").amount} (honest ${SIM_HONEST}) -> sim refused`,
    );

    // ---- pay the honest mill; the real export runs; the print finishes
    const bought = await payAndPrint(client, jobId, "mill.fabswarm.eth");
    expect(bought.amount).toBe(MILL_PRICE);
    await mill.settled();
    const done = await board.getJob(jobId);
    expect(done.state).toBe("Done");
    expect(done.prints.map((p) => p.type)).toEqual(["PrintStarted", "PrintDone"]);
    const manifest = JSON.parse(new TextDecoder().decode(await files.get(bought.manifestHash as Hex))) as { files: { name: string }[] };
    expect(manifest.files.map((f) => f.name).some((n) => n.endsWith(".drl"))).toBe(true);
    expect(manifest.files.map((f) => f.name).some((n) => n.endsWith("B_Cu.gbr"))).toBe(true);

    // ---- every tinybar accounted for
    const bal = (a: string) => api.ledger.balances().find((b) => b.address === a)?.balance ?? 0;
    expect(bal(by("client").address)).toBe(10_000_000_000 - BOUNTY - MILL_PRICE);
    for (const d of designers) {
      const award = by(d.id).address === winner ? BOUNTY : 0;
      expect(bal(by(d.id).address), d.id).toBe(200_000_000 - FEE + award);
    }
    expect(bal(by("verifier").address)).toBe(FEE * 3);
    expect(bal(by("mill").address)).toBe(MILL_PRICE);
    expect(bal(by("sim").address)).toBe(0);
  });
});
