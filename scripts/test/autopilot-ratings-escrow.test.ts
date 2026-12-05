// The autopilot's market cycle on a throwaway anvil with BOTH on-chain extras switched on the way the real stack switches them on:
// PCBX_RATINGS_ADDRESS and PCBX_ESCROW_ADDRESS in the env, every actor's ports built by chainPortsFromEnv from that env.
//
//   run 1: post, designers compete, finalize; the print is LOCKED in PrintEscrow (the mill's balance does not move), the mill
//          prints and marks it delivered, the autopilot RELEASES it after PrintDone (the mill's balance rises by exactly the quote,
//          in the release block and not before), then rates the mill 5 and the winner 5 on chain.
//   run 2: the same cycle; get_quotes reads run 1's rating of the mill from the Ratings contract and the choice uses it.
//
// The API (files and registry only), the verifier and both manufacturers run in-process behind a routed fetch (nothing listens on
// a port: the live stack may be using 8787/8788/8791/8792). KiCad is a fake pipeline. Needs anvil (Foundry); nothing leaves localhost.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { chainPortsFromEnv, EvmRatings, makeClients, printEscrowAbi, printEscrowDeployData, ratingsDeployData } from "@fabswarm/adapter-evm";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "@fabswarm/adapter-evm/testing";
import { commitLayout, createCtx, listOpenJobs, requestVerification, revealLayout, type KitCtx } from "@fabswarm/agent-kit";
import { makeApi } from "@fabswarm/api/testing";
import seedFile from "@fabswarm/api/seed" with { type: "json" };
import { canonicalBytes, HttpFiles, HttpRegistry, type Address, type Hex, type Report } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { createManufacturer } from "@fabswarm/manufacturer";
import { createVerifierApp } from "@fabswarm/verifier";
import { decodeEventLog, type Hash } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { clientCtx, runCycle, type CycleResult } from "../src/autopilot.ts";
import { generateEnv, parseActors, parseEnv, type ActorId } from "../src/keys.ts";

const API = "http://api.test";
const U = 10n ** 10n; // PCBX_CHAIN_UNITS=scaled: one port unit (tinybar) is 10^10 wei on the wire and in the contracts
const START: Record<ActorId, bigint> = { client: 10_000_000_000n, d1: 200_000_000n, d2: 200_000_000n, d3: 200_000_000n, verifier: 100_000_000n, mill: 100_000_000n, sim: 100_000_000n };
const IMAGE = "fabswarm-pipeline:test";
const DESIGNERS = ["d1", "d2"] as const;
const FEATURES: Record<(typeof DESIGNERS)[number], Report["features"]> = {
  d1: { areaMm2: 1365, width: 4550, height: 3000, holes: 14, layers: 1 },
  d2: { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 }, // d2 wins (smallest passing board)
};

const dirs: string[] = [];
const tmp = (prefix: string) => (dirs.push(mkdtempSync(join(tmpdir(), prefix))), dirs.at(-1)!);

// The fake KiCad pipeline (as in tests/e2e): `verify` builds the report from its arguments and the features written into the
// fake layout, `export` writes two fab files. Hashes always match, like the real image.
type RunResult = { code: number; stdout: Uint8Array; stderr: string; timedOut: boolean };
async function fakePipeline(args: string[], opts: { mounts: { host: string; container: string }[] }): Promise<RunResult> {
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  if (args[0] === "verify") {
    const work = opts.mounts.find((m) => m.container === "/work")!.host;
    const features = JSON.parse(/features=(\{[^}]*\})/.exec(readFileSync(join(work, "layout.kicad_pcb"), "utf8"))![1]!) as Report["features"];
    const get = (flag: string) => args[args.indexOf(flag) + 1]!;
    const report: Report = {
      v: 1, jobId: Number(get("--job")), designer: get("--designer") as Address, layoutHash: get("--layout-hash") as Hex,
      draftHash: get("--draft-hash") as Hex, rulesHash: get("--rules-hash") as Hex, image: get("--image"),
      checks: { parts: true, geometry: true, nets: true, drcErrors: 0, unconnected: 0, outline: true, layers: true }, features, pass: true,
    };
    return { code: 0, stdout: canonicalBytes(report), stderr: "", timedOut: false };
  }
  if (args[0] === "export") {
    const out = opts.mounts.find((m) => m.container === "/out")!.host;
    writeFileSync(join(out, "board-B_Cu.gbr"), "G04 copper*");
    writeFileSync(join(out, "board.drl"), "M48");
    const manifest = { files: [{ name: "board-B_Cu.gbr", sha256: sha("G04 copper*") }, { name: "board.drl", sha256: sha("M48") }] };
    return { code: 0, stdout: new TextEncoder().encode(JSON.stringify(manifest)), stderr: "", timedOut: false };
  }
  throw new Error(`fake pipeline: unexpected command ${args[0]}`);
}

let anvil: Anvil;
let m: Awaited<ReturnType<typeof market>>;
beforeAll(async () => {
  anvil = await startAnvil();
  m = await market(anvil);
}, 60_000);
afterAll(async () => {
  await anvil?.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function market(anvil: Anvil) {
  const c = testClients(anvil.rpcUrl);
  await c.test.setBlockTimestampInterval({ interval: 1 });
  const actors = parseActors(parseEnv(generateEnv()), "fabswarm.eth");
  const by = (id: ActorId) => actors.find((a) => a.id === id)!;
  for (const a of actors) await c.test.setBalance({ address: a.address, value: START[a.id] * U });

  // the board, then Ratings and PrintEscrow NEXT TO it, all from anvil's dev account (it takes no part in the market)
  const deployer = privateKeyToAccount(ANVIL_KEYS[0]!);
  const board = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer, verifier: by("verifier").address as Address });
  const deploy = async (data: Hex) => (await c.public.waitForTransactionReceipt({ hash: await c.wallet.sendTransaction({ account: deployer, data, chain: c.wallet.chain }) })).contractAddress!.toLowerCase() as Address;
  const ratingsAddress = await deploy(ratingsDeployData(board.address));
  const escrowAddress = await deploy(printEscrowDeployData(board.address));

  // what `make demo-external` hands every process, plus the two extras
  const env = {
    PCBX_API_URL: API, PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: board.address, PCBX_CHAIN_UNITS: "scaled",
    PCBX_CHAIN_START_BLOCK: String(board.blockNumber), PCBX_RATINGS_ADDRESS: ratingsAddress, PCBX_ESCROW_ADDRESS: escrowAddress,
  };

  // chain time: deadlines are block.timestamp; the test moves it with evm_setNextBlockTimestamp + mine, every agent reads clock.t
  const clock = { t: 0, async sync() { clock.t = Number((await c.public.getBlock({ blockTag: "latest" })).timestamp); return clock.t; } };
  await clock.sync();
  const setTime = async (t: number) => {
    await c.test.setNextBlockTimestamp({ timestamp: BigInt(t) });
    await c.test.mine({ blocks: 1 });
    await clock.sync();
  };

  // files and the registry on the in-process API; every HTTP hop re-reads the chain clock first
  const api = makeApi({ t0: 1000 });
  api.registry.seed(seedFile.records);
  for (const a of actors) {
    if (!a.name) continue;
    api.registry.setText(a.name, "addr", a.address);
    if (a.id === "mill" || a.id === "sim" || a.id === "verifier") api.registry.setText(a.name, "eth.fabswarm.hedera-account", a.address);
  }
  const apps: Record<string, { request: (url: string, init?: RequestInit) => Response | Promise<Response> }> = { [API]: { request: (u, i) => api.fetch(u, i) } };
  const routed = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const app = apps[new URL(url).origin];
    if (!app) throw new TypeError(`nothing listens at ${url}`);
    await clock.sync();
    return app.request(url, init);
  }) as typeof fetch;
  const files = new HttpFiles(API, routed);
  const registry = new HttpRegistry(API, routed);

  // every service builds its ports from the SAME env with its own key, exactly as its main.ts does
  const portsOf = (id: ActorId) => chainPortsFromEnv(env, { key: by(id).key });
  const v = await portsOf("verifier");
  expect(v.escrow, "PCBX_ESCROW_ADDRESS gives the services the escrow").toBeDefined();
  apps["http://localhost:8788"] = createVerifierApp({
    board: v.board, registry, files, paymentVerifier: v.paymentVerifier, claims: new MemoryClaims(), address: by("verifier").address as Address,
    name: "verifier.fabswarm.eth", image: IMAGE, runPipeline: fakePipeline as never, now: () => clock.t, workDir: tmp("fabswarm-re-verify-"), network: v.network, asset: v.asset,
  });
  for (const [id, cheat, origin] of [["mill", 1, "http://localhost:8791"], ["sim", 1.4, "http://localhost:8792"]] as const) {
    const p = await portsOf(id);
    apps[origin] = createManufacturer({ name: `${id}.fabswarm.eth`, address: by(id).address as Address, cheat, simulate: true, printSeconds: 0 }, {
      board: p.board, registry, files, paymentVerifier: p.paymentVerifier, claims: new MemoryClaims(), runPipeline: fakePipeline as never, image: IMAGE,
      sleep: async () => {}, workDir: tmp(`fabswarm-re-print-${id}-`), network: p.network, asset: p.asset,
    }).app;
  }
  const designers = new Map<string, KitCtx>();
  for (const id of DESIGNERS) {
    const p = await portsOf(id);
    designers.set(id, createCtx({ apiUrl: API, key: by(id).key, home: tmp(`fabswarm-re-kit-${id}-`), fetch: routed, now: () => clock.t, ports: { board: p.board, payments: p.payments, files, registry }, network: p.network, asset: p.asset }));
  }

  // the client exactly as the autopilot builds it from the env (clientCtx), only its HTTP routed in-process
  const client = await clientCtx(env, by("client").key, tmp("fabswarm-re-client-"), undefined, { fetch: routed, now: () => clock.t });
  const ratings = new EvmRatings({ clients: makeClients({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID }), address: ratingsAddress });
  return { c, by, env, clock, setTime, client, designers, ratings, escrowAddress, ratingsAddress };
}

// The designers' side of one job, run from the autopilot's first wait: commit, cross the commit deadline, reveal, get verified,
// cross the score deadline. Later waits (the print) just let the manufacturer's background work run.
function driver(log: string[]) {
  let designed = false;
  return async () => {
    if (!designed) {
      designed = true;
      const d1 = m.designers.get("d1")!;
      const [job] = await listOpenJobs(d1);
      if (!job) throw new Error("the autopilot's job is not open");
      for (const id of DESIGNERS) {
        const layout = join(tmp(`fabswarm-re-layout-${id}-`), "board.kicad_pcb");
        writeFileSync(layout, `(kicad_pcb (fake ${id}) features=${JSON.stringify(FEATURES[id])})`);
        await commitLayout(m.designers.get(id)!, job.jobId, layout);
      }
      await m.setTime(job.commitDl);
      for (const id of DESIGNERS) await revealLayout(m.designers.get(id)!, job.jobId);
      for (const id of DESIGNERS) expect((await requestVerification(m.designers.get(id)!, job.jobId)).report.pass).toBe(true);
      await m.setTime(job.scoreDl + 1);
      log.push(`(test) designers done for job ${job.jobId}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 200));
  };
}

async function cycle(): Promise<{ r: CycleResult; log: string[] }> {
  const log: string[] = [];
  const r = await runCycle(m.client, {
    stepMinutes: 1, escrow: m.client.escrow!, now: () => m.clock.t, sleep: driver(log), log: (l) => void log.push(l),
  });
  return { r, log };
}

const balanceAt = (a: string, blockNumber: bigint) => m.c.public.getBalance({ address: a as Address, blockNumber });

describe("autopilot with PCBX_RATINGS_ADDRESS and PCBX_ESCROW_ADDRESS on anvil", () => {
  let first: Awaited<ReturnType<typeof cycle>>;

  test("the client ctx built from the env carries both contracts", () => {
    expect(m.client.ratings).toBeDefined();
    expect(m.client.escrow).toBeDefined();
  });

  test("run 1: the print is locked, delivered, then released (the mill is paid only in the release block), and both are rated", async () => {
    first = await cycle();
    const { r, log } = first;
    const mill = m.by("mill").address.toLowerCase();
    expect(r.pick, log.join("\n")).toBe("mill.fabswarm.eth");
    expect(r.winner).toBe(m.by("d2").address.toLowerCase());
    expect(r.done, log.join("\n")).toBe(true);
    expect(log.some((l) => /sim\.fabswarm\.eth: .*REFUSED \(AMOUNT\)/.test(l)), "the cheating sim is refused").toBe(true);
    expect(log.some((l) => /^mill\.fabswarm\.eth: .*-> OK \| unrated \(neutral 3\)/.test(l)), "run 1 sees the mill unrated").toBe(true);

    // the payment was a LOCK: its receipt holds the escrow's Locked event naming the mill and the quoted amount
    const lockRx = await m.c.public.getTransactionReceipt({ hash: r.paymentRef as Hash });
    expect(lockRx.to?.toLowerCase()).toBe(m.escrowAddress);
    const locked = lockRx.logs.filter((l) => l.address.toLowerCase() === m.escrowAddress).map((l) => decodeEventLog({ abi: printEscrowAbi, data: l.data, topics: l.topics })).find((e) => e.eventName === "Locked")!;
    const { payee, amount } = locked.args as unknown as { payee: Address; amount: bigint }; // wei: the contract holds the value as sent
    expect(payee.toLowerCase()).toBe(mill);

    // the release: sent by the client after PrintDone, and the mill's balance rises by exactly the locked amount in that block
    expect(r.releaseTx).toMatch(/^0x[0-9a-f]{64}$/);
    const relRx = await m.c.public.getTransactionReceipt({ hash: r.releaseTx as Hash });
    expect(relRx.status).toBe("success");
    expect(relRx.from.toLowerCase()).toBe(m.by("client").address.toLowerCase());
    const before = await balanceAt(mill, relRx.blockNumber - 1n);
    const after = await balanceAt(mill, relRx.blockNumber);
    expect(amount % U, "the lock holds whole tinybars (scaled units: 10^10 wei each)").toBe(0n);
    expect(after - before, "the mill is paid at release, exactly the locked amount").toBe(amount);
    // ... and not before: from the lock to just before the release the mill only SPENT (gas for PrintStarted, PrintDone, Delivered)
    expect(await balanceAt(mill, relRx.blockNumber - 1n)).toBeLessThanOrEqual(await balanceAt(mill, lockRx.blockNumber));
    expect(await m.c.public.getBalance({ address: m.escrowAddress })).toBe(0n);
    expect(relRx.blockNumber).toBeGreaterThan(lockRx.blockNumber);

    // the ratings: the mill 5 and the winner 5, on chain, from the client
    expect(r.ratingTxs).toHaveLength(2);
    expect(await m.ratings.scoreOf(mill as Address, "manufacturer")).toMatchObject({ count: 1, sum: 5 });
    expect(await m.ratings.scoreOf(m.by("d2").address.toLowerCase() as Address, "designer")).toMatchObject({ count: 1, sum: 5 });
    expect(log.some((l) => /^escrow: released lock \d+/.test(l))).toBe(true);
  }, 120_000);

  test("run 2: the autopilot reads run 1's on-chain rating of the mill and weighs its quote by it", async () => {
    const { r, log } = await cycle();
    expect(log.some((l) => /^mill\.fabswarm\.eth: .*-> OK \| rating 5 \(1 job\), effective /.test(l)), log.join("\n")).toBe(true);
    expect(log.some((l) => /^chose mill\.fabswarm\.eth: /.test(l))).toBe(true);
    expect(r.pick).toBe("mill.fabswarm.eth");
    expect(r.releaseTx).toMatch(/^0x/);
    expect(await m.ratings.scoreOf(m.by("mill").address.toLowerCase() as Address, "manufacturer")).toMatchObject({ count: 2, sum: 10 });
  }, 120_000);
});
