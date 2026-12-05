import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { envFileCandidates, kitHomeFor } from "../lib/control/config.ts";
import { createControlLoaders } from "../lib/control/loaders.ts";
import { CLIENT } from "./fixtures/addresses.ts";
import { fakeApi } from "./fixtures/fakeApi.ts";
import { T0 } from "./fixtures/jobs.ts";

const cfg = { rootName: "fabswarm.eth", apiUrl: "http://localhost:8787" } // a local site: loopback agents are probed (a public one shows them off-site);

describe("createControlLoaders.loadOverview", () => {
  it("gathers the health strip's targets, designer activity, recent jobs and the client's balance", async () => {
    const seen: string[] = [];
    const loaders = createControlLoaders(fakeApi(undefined, []), cfg, async (u) => (seen.push(String(u)), new Response("{}")));
    const o = await loaders.loadOverview({ nowSec: T0 + 100, clientAddress: CLIENT });
    expect(o.services.map((s) => [s.id, s.up])).toEqual([["api", true], ["verifier.fabswarm.eth", true], ["mill.fabswarm.eth", true], ["sim.fabswarm.eth", true]]);
    expect(o.services.find((s) => s.id === "sim.fabswarm.eth")?.simulated).toBe(true);
    expect(seen).toContain("http://localhost:8791/health"); // the registry's endpoint for the mill
    expect(seen).toContain("http://localhost:8787/health");
    expect(o.designers.map((d) => d.name)).toEqual(["d1.fabswarm.eth", "d2.fabswarm.eth", "d3.fabswarm.eth"]);
    expect(o.recentJobs.map((j) => j.jobId)).toEqual([3, 2, 1]);
    expect(o.clientBalance).toBe(1_232_360_000);
    expect(o.lastSeq).toBeGreaterThan(0);
  });

  it("a stopped service is shown down, not an error", async () => {
    const loaders = createControlLoaders(fakeApi(), cfg, async (u) => {
      if (String(u).includes("8791")) throw new TypeError("fetch failed");
      return new Response("{}");
    });
    const o = await loaders.loadOverview({ nowSec: T0, clientAddress: CLIENT });
    expect(o.services.find((s) => s.id === "mill.fabswarm.eth")).toMatchObject({ up: false });
    expect(o.services.find((s) => s.id === "api")).toMatchObject({ up: true });
  });
});

describe("env file and kit home", () => {
  it("PCBX_ENV_FILE wins; otherwise .env.local here, then one directory up (the repo root when run from web/)", () => {
    expect(envFileCandidates({ PCBX_ENV_FILE: "/x/keys.env" }, "/repo/web")).toEqual(["/x/keys.env"]);
    expect(envFileCandidates({}, "/repo/web")).toEqual([join("/repo/web", ".env.local"), join(dirname(resolve("/repo/web")), ".env.local")]);
  });

  it("the kit home is PCBX_KIT_HOME, never the default ~/.fabswarm-kit, and otherwise a fresh temp directory", () => {
    expect(kitHomeFor({ PCBX_KIT_HOME: "/data/kit" }, () => "/tmp/made")).toBe("/data/kit");
    expect(kitHomeFor({}, () => "/tmp/made")).toBe("/tmp/made");
    expect(kitHomeFor({ PCBX_KIT_HOME: "  " }, () => "/tmp/made")).toBe("/tmp/made");
  });
});
