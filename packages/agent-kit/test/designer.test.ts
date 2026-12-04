import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { canonicalize, commitment, decodeHeader, encodeHeader, hashBytes, hashJson, HEADERS, mergeRules, Rules, type PaymentRequired } from "@fabswarm/core";
import { jobFingerprint } from "../src/budget.ts";
import { postJob } from "../src/client.ts";
import { commitLayout, getJob, listOpenJobs, requestVerification, revealLayout } from "../src/designer.ts";
import { ATTACKER, cleanup, DRAFT, DURATIONS, FEE, FEE_RECIPIENT, KEY_DESIGNER, REPORT_FEATURES, RULES, setup } from "./harness.ts";

afterAll(cleanup);
const LAYOUT = "(kicad_pcb (version 20240108) the smallest board)";

async function posted(s: Awaited<ReturnType<typeof setup>>) {
  return (await postJob(s.client, DRAFT, 300_000_000, DURATIONS)).jobId;
}

describe("listOpenJobs", () => {
  test("only jobs still in the Commit phase", async () => {
    const s = await setup();
    const first = await posted(s); // commitDl 1060
    s.api.clock.t = 1100; // the first job is now in Reveal
    const second = await posted(s); // commitDl 1160
    const open = await listOpenJobs(s.designer);
    expect(open.map((j) => j.jobId)).toEqual([second]);
    expect(open[0]!.state).toBe("Commit");
    expect(first).not.toBe(second);
  });
});

describe("getJob", () => {
  test("returns the job, the draft and the rules, each hash-checked", async () => {
    const s = await setup();
    const id = await posted(s);
    const { job, draft, rules } = await getJob(s.designer, id);
    expect(job.jobId).toBe(id);
    expect(draft).toEqual(DRAFT);
    const mfr = await Promise.all(["mill.fabswarm.eth", "sim.fabswarm.eth"].map(async (n) => Rules.parse(JSON.parse((await s.registry.getText(n, RULES))!))));
    expect(rules).toEqual(mergeRules(mfr, DRAFT.limits));
    expect(hashJson(rules)).toBe(job.rulesHash);
  });

  test("a tampered draft file served by the API is a hash mismatch", async () => {
    const s = await setup();
    const id = await posted(s);
    const job = await s.board.getJob(id);
    s.intercept = async (url, init, next) =>
      url.endsWith(`/files/${job.draftHash}`) ? new Response(canonicalize({ ...DRAFT, title: "evil" })) : next(url, init);
    await expect(getJob(s.designer, id)).rejects.toThrow(/hash mismatch/);
  });

  test("a tampered rules file is a hash mismatch too (a looser rule set must never reach the designer)", async () => {
    const s = await setup();
    const id = await posted(s);
    const job = await s.board.getJob(id);
    s.intercept = async (url, init, next) =>
      url.endsWith(`/files/${job.rulesHash}`) ? new Response(canonicalize({ v: 1, layers: 2, minTrack: 1, minClearance: 1, minDrill: 1, edgeClearance: 0, maxWidth: 1, maxHeight: 1 })) : next(url, init);
    await expect(getJob(s.designer, id)).rejects.toThrow(/hash mismatch/);
  });

  test("an unknown job is an error", async () => {
    const s = await setup();
    await expect(getJob(s.designer, 99)).rejects.toThrow(/NO_JOB/);
  });
});

describe("commitLayout and revealLayout", () => {
  test("a commit then a reveal round-trips through the in-process api", async () => {
    const s = await setup();
    const id = await posted(s);
    const path = s.writeTmp("a.kicad_pcb", LAYOUT);
    const me = s.designer.account.address;
    expect(me).not.toBe(me.toLowerCase());

    const c = await commitLayout(s.designer, id, path);
    const layoutHash = hashBytes(new TextEncoder().encode(LAYOUT));
    expect(c.layoutHash).toBe(layoutHash);
    expect(c.txRef).toMatch(/^E-/);
    expect((await s.board.getJob(id)).commits).toEqual([me.toLowerCase()]); // the lowercased address

    s.api.clock.t = 1090; // reveal window
    const r = await revealLayout(s.designer, id);
    expect(r.layoutHash).toBe(layoutHash);
    const job = await s.board.getJob(id);
    expect(job.reveals).toEqual([{ designer: me.toLowerCase(), layoutHash, order: 1 }]);
    expect(new TextDecoder().decode(await s.files.get(layoutHash))).toBe(LAYOUT);
  });

  test("the salt is on disk BEFORE the commit is sent, and the commitment uses it", async () => {
    const s = await setup();
    const id = await posted(s);
    const path = s.writeTmp("a.kicad_pcb", LAYOUT);
    let onDisk: { salts: Record<string, string> } | undefined;
    let sent: { commitment: string } | undefined;
    s.intercept = async (url, init, next) => {
      if (url.endsWith(`/jobs/${id}/commit`)) {
        onDisk = JSON.parse(readFileSync(join(s.homeOf(s.designer), "state.json"), "utf8"));
        sent = JSON.parse(String(init!.body));
      }
      return next(url, init);
    };
    await commitLayout(s.designer, id, path);
    const diskSalt = Object.entries(onDisk!.salts).find(([k]) => k.startsWith(`${id}@`))?.[1];
    expect(diskSalt).toMatch(/^0x[0-9a-f]{64}$/);
    const layoutHash = hashBytes(new TextEncoder().encode(LAYOUT));
    expect(sent!.commitment).toBe(commitment(id, s.designer.account.address, layoutHash, diskSalt as `0x${string}`));
    expect(JSON.stringify(s.stateOf(s.designer))).toContain(diskSalt!);
  });

  test("the salt is random per commit and never shown to the caller", async () => {
    const s = await setup();
    const a = await posted(s);
    const b = await posted(s);
    const path = s.writeTmp("a.kicad_pcb", LAYOUT);
    const ra = await commitLayout(s.designer, a, path);
    await commitLayout(s.designer, b, path);
    expect(s.saltOf(s.designer, a)).not.toBe(s.saltOf(s.designer, b));
    expect(JSON.stringify(ra)).not.toContain(s.saltOf(s.designer, a)!);
  });

  test("a crash between the commit and the reveal loses nothing: the commit landed but the reply was lost; reveal still works", async () => {
    const s = await setup();
    const id = await posted(s);
    const path = s.writeTmp("a.kicad_pcb", LAYOUT);
    s.intercept = async (url, init, next) => {
      const res = await next(url, init);
      if (url.endsWith(`/jobs/${id}/commit`)) throw new TypeError("fetch failed: connection reset");
      return res;
    };
    await expect(commitLayout(s.designer, id, path)).rejects.toThrow(/connection reset/);
    s.intercept = null;
    expect((await s.board.getJob(id)).commits).toHaveLength(1);
    // a fresh process on the same home
    const restarted = s.ctx(KEY_DESIGNER, { home: s.homeOf(s.designer) });
    s.api.clock.t = 1090;
    await revealLayout(restarted, id);
    expect((await s.board.getJob(id)).reveals).toHaveLength(1);
  });

  test("what is revealed is what was committed, even if the file on disk changed afterwards", async () => {
    const s = await setup();
    const id = await posted(s);
    const path = s.writeTmp("a.kicad_pcb", LAYOUT);
    await commitLayout(s.designer, id, path);
    writeFileSync(path, "(kicad_pcb something else entirely)");
    s.api.clock.t = 1090;
    const r = await revealLayout(s.designer, id);
    expect(r.layoutHash).toBe(hashBytes(new TextEncoder().encode(LAYOUT)));
  });

  test("a second commit with a different file is refused and does not lose the first one's salt", async () => {
    const s = await setup();
    const id = await posted(s);
    await commitLayout(s.designer, id, s.writeTmp("a.kicad_pcb", LAYOUT));
    const before = JSON.stringify(s.stateOf(s.designer));
    await expect(commitLayout(s.designer, id, s.writeTmp("b.kicad_pcb", "(kicad_pcb other)"))).rejects.toThrow(/already committed/);
    expect(JSON.stringify(s.stateOf(s.designer))).toBe(before);
    s.api.clock.t = 1090;
    expect((await revealLayout(s.designer, id)).layoutHash).toBe(hashBytes(new TextEncoder().encode(LAYOUT)));
  });

  test("a commit that never reached the board can be redone with another file (the old salt is replaced)", async () => {
    const s = await setup();
    const id = await posted(s);
    s.intercept = async (url, init, next) => {
      if (url.endsWith(`/jobs/${id}/commit`)) throw new TypeError("fetch failed: down"); // never delivered
      return next(url, init);
    };
    await expect(commitLayout(s.designer, id, s.writeTmp("a.kicad_pcb", LAYOUT))).rejects.toThrow(/down/);
    s.intercept = null;
    await commitLayout(s.designer, id, s.writeTmp("b.kicad_pcb", "(kicad_pcb better)"));
    s.api.clock.t = 1090;
    expect((await revealLayout(s.designer, id)).layoutHash).toBe(hashBytes(new TextEncoder().encode("(kicad_pcb better)")));
  });

  test("two PARALLEL commit_layout calls for one job: one commit lands, the other is refused, and the winning salt is never overwritten", async () => {
    const s = await setup();
    const id = await posted(s);
    const a = s.writeTmp("a.kicad_pcb", "(kicad_pcb A)");
    const b = s.writeTmp("b.kicad_pcb", "(kicad_pcb B)");
    const r = await Promise.allSettled([commitLayout(s.designer, id, a), commitLayout(s.designer, id, b)]);
    expect(r.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    const won = (r.find((x) => x.status === "fulfilled") as PromiseFulfilledResult<{ layoutHash: string }>).value.layoutHash;
    expect(String((r.find((x) => x.status === "rejected") as PromiseRejectedResult).reason.message)).toMatch(/already committed/);
    expect((await s.board.getJob(id)).commits).toHaveLength(1);
    expect(s.layoutOf(s.designer, id)).toBe(won); // what was stored is what landed
    s.api.clock.t = 1090;
    expect((await revealLayout(s.designer, id)).layoutHash).toBe(won); // and it reveals (the salt matches the commitment)
  });

  test("parallel commits for DIFFERENT jobs do not wait for each other's failure", async () => {
    const s = await setup();
    const one = await posted(s);
    const two = await posted(s);
    const path = s.writeTmp("a.kicad_pcb", LAYOUT);
    const r = await Promise.allSettled([commitLayout(s.designer, one, path), commitLayout(s.designer, two, path)]);
    expect(r.map((x) => x.status)).toEqual(["fulfilled", "fulfilled"]);
  });

  test("reveal without a commit throws /no commitment/", async () => {
    const s = await setup();
    const id = await posted(s);
    s.api.clock.t = 1090;
    await expect(revealLayout(s.designer, id)).rejects.toThrow(/no commitment/);
  });

  test("outside the commit phase, or with an unreadable file, nothing is stored", async () => {
    const s = await setup();
    const id = await posted(s);
    await expect(commitLayout(s.designer, id, join(s.homeOf(s.designer), "missing.kicad_pcb"))).rejects.toThrow(/missing\.kicad_pcb/);
    s.api.clock.t = 1070;
    await expect(commitLayout(s.designer, id, s.writeTmp("a.kicad_pcb", LAYOUT))).rejects.toThrow(/commit phase/);
    await expect(commitLayout(s.designer, 99, s.writeTmp("a.kicad_pcb", LAYOUT))).rejects.toThrow(/NO_JOB/);
    expect(existsSync(join(s.homeOf(s.designer), "state.json"))).toBe(false); // nothing was ever saved
  });

  test("an empty layout file is refused", async () => {
    const s = await setup();
    const id = await posted(s);
    await expect(commitLayout(s.designer, id, s.writeTmp("empty.kicad_pcb", ""))).rejects.toThrow(/empty/);
  });

  test("with an unreadable state file the commit is NOT sent (no salt could be kept)", async () => {
    const s = await setup();
    const id = await posted(s);
    const home = s.homeOf(s.designer);
    writeFileSync(join(home, "state.json"), "{ nope");
    const broken = s.ctx(KEY_DESIGNER, { home });
    await expect(commitLayout(broken, id, s.writeTmp("a.kicad_pcb", LAYOUT))).rejects.toThrow(/corrupt/);
    expect((await s.board.getJob(id)).commits).toEqual([]);
  });

  test("the layout copy is tamper-checked at reveal", async () => {
    const s = await setup();
    const id = await posted(s);
    await commitLayout(s.designer, id, s.writeTmp("a.kicad_pcb", LAYOUT));
    const hash = hashBytes(new TextEncoder().encode(LAYOUT));
    writeFileSync(join(s.homeOf(s.designer), "layouts", `${hash}.kicad_pcb`), "(kicad_pcb tampered)");
    s.api.clock.t = 1090;
    await expect(revealLayout(s.designer, id)).rejects.toThrow(/hash mismatch/);
    expect((await s.board.getJob(id)).reveals).toEqual([]);
  });

  test("the layout copy going missing is a clear error", async () => {
    const s = await setup();
    const id = await posted(s);
    await commitLayout(s.designer, id, s.writeTmp("a.kicad_pcb", LAYOUT));
    const hash = hashBytes(new TextEncoder().encode(LAYOUT));
    rmSync(join(s.homeOf(s.designer), "layouts", `${hash}.kicad_pcb`));
    s.api.clock.t = 1090;
    await expect(revealLayout(s.designer, id)).rejects.toThrow(/no stored layout/);
  });
});

describe("requestVerification", () => {
  async function revealed(s: Awaited<ReturnType<typeof setup>>) {
    const id = await posted(s);
    await commitLayout(s.designer, id, s.writeTmp("a.kicad_pcb", LAYOUT));
    s.api.clock.t = 1090;
    await revealLayout(s.designer, id);
    return id;
  }

  test("with a fake verifier, pays 10000000 and returns the report", async () => {
    const s = await setup();
    const id = await revealed(s);
    const r = await requestVerification(s.designer, id);
    expect(s.transfers()).toBe(1);
    expect(s.api.ledger.balance(FEE_RECIPIENT)).toBe(FEE);
    expect(s.api.ledger.balance(s.designer.account.address)).toBe(200_000_000 - FEE);
    expect(r.report).toMatchObject({ jobId: id, designer: s.designer.account.address.toLowerCase(), pass: true, features: REPORT_FEATURES });
    expect(hashJson(r.report)).toBe(r.reportHash);
    const job = await s.board.getJob(id);
    expect(job.scores).toEqual([{ designer: s.designer.account.address.toLowerCase(), pass: true, areaMm2: 812, reportHash: r.reportHash }]);
    expect(s.verifierCalls).toHaveLength(1);
    expect(s.paid(s.designer, `verify:${id}`)).toMatchObject({ amount: FEE });
  });

  test("the fee is under the budget: maxPerBoard below the fee means ask the human, with no payment", async () => {
    const s = await setup();
    const id = await revealed(s);
    const tight = s.ctx(KEY_DESIGNER, { home: s.homeOf(s.designer), policy: { maxPerBoard: 5_000_000 } });
    await expect(requestVerification(tight, id)).rejects.toThrow(/ask the human/);
    expect(s.transfers()).toBe(0);
    expect(s.verifierCalls).toHaveLength(0);
  });

  test("a verifier asking more than its registry price is unverified, nothing is paid", async () => {
    const s = await setup();
    const id = await revealed(s);
    s.intercept = async (url, init, next) => {
      const res = await next(url, init);
      if (!url.endsWith(":8788/verify") || res.status !== 402) return res;
      const required = decodeHeader<PaymentRequired>(res.headers.get(HEADERS.required)!);
      required.accepts[0]!.amount = String(FEE * 5);
      return new Response(res.body, { status: 402, headers: { "content-type": "application/json", [HEADERS.required]: encodeHeader(required) } });
    };
    await expect(requestVerification(s.designer, id)).rejects.toThrow(/unverified quote.*amount/i);
    expect(s.transfers()).toBe(0);
  });

  test("a fee payable to someone other than the registry's account is unverified", async () => {
    const s = await setup();
    const id = await revealed(s);
    s.intercept = async (url, init, next) => {
      const res = await next(url, init);
      if (!url.endsWith(":8788/verify") || res.status !== 402) return res;
      const required = decodeHeader<PaymentRequired>(res.headers.get(HEADERS.required)!);
      required.accepts[0]!.payTo = ATTACKER;
      return new Response(res.body, { status: 402, headers: { "content-type": "application/json", [HEADERS.required]: encodeHeader(required) } });
    };
    await expect(requestVerification(s.designer, id)).rejects.toThrow(/unverified quote.*payTo/i);
    expect(s.transfers()).toBe(0);
  });

  test("a fee quote for another designer or job is unverified", async () => {
    const s = await setup();
    const id = await revealed(s);
    s.intercept = async (url, init, next) => {
      const res = await next(url, init);
      if (!url.endsWith(":8788/verify") || res.status !== 402) return res;
      const required = decodeHeader<PaymentRequired>(res.headers.get(HEADERS.required)!);
      required.accepts[0]!.extra = { jobId: id, designer: ATTACKER };
      return new Response(res.body, { status: 402, headers: { "content-type": "application/json", [HEADERS.required]: encodeHeader(required) } });
    };
    await expect(requestVerification(s.designer, id)).rejects.toThrow(/unverified quote/);
    expect(s.transfers()).toBe(0);
  });

  test("a report whose bytes do not hash to the reported reportHash is a hash mismatch", async () => {
    const s = await setup();
    const id = await revealed(s);
    s.intercept = async (url, init, next) => {
      const res = await next(url, init);
      if (!url.endsWith(":8788/verify") || res.status !== 200) return res;
      const body = (await res.json()) as { reportHash: string; report: { features: { areaMm2: number } } };
      body.report.features.areaMm2 = 1;
      return new Response(JSON.stringify(body), { status: 200, headers: res.headers });
    };
    await expect(requestVerification(s.designer, id)).rejects.toThrow(/hash mismatch/);
  });

  test("verification of a layout that was never revealed fails before any money moves (the verifier refuses to quote)", async () => {
    const s = await setup();
    const id = await posted(s);
    await expect(requestVerification(s.designer, id)).rejects.toThrow(/NOT_REVEALED/);
    expect(s.transfers()).toBe(0);
  });

  test("asking twice does not pay twice: ALREADY_SCORED comes before a quote", async () => {
    const s = await setup();
    const id = await revealed(s);
    await requestVerification(s.designer, id);
    await expect(requestVerification(s.designer, id)).rejects.toThrow(/ALREADY_SCORED/);
    expect(s.transfers()).toBe(1);
  });

  test("a verify fee already recorded as paid for this job is refused by the budget even if the verifier would quote", async () => {
    const s = await setup();
    const id = await revealed(s);
    s.designer.budget.record(FEE, id, "verify", "L-earlier", jobFingerprint(await s.board.getJob(id)));
    await expect(requestVerification(s.designer, id)).rejects.toThrow(/ask the human/);
    expect(s.transfers()).toBe(0);
  });
});
