import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// render.yaml is the public deployment: these tests pin the rules in docs/superpowers/specs/2026-12-04-render-deploy-design.md
// (the website) and 2026-12-04-render-api-design.md (the API service).
const yaml = readFileSync(new URL("../../render.yaml", import.meta.url), "utf8");
const stripComments = (s: string) => s.replace(/#.*$/gm, "");

// The text of one service: from its `  - type:` line to the next one.
function serviceBlock(name: string): string {
  const block = yaml.split(/^(?=  - type:)/m).find((chunk) => new RegExp(`^\\s*name:\\s*${name}\\s*$`, "m").test(chunk));
  if (!block) throw new Error(`render.yaml has no service named ${name}`);
  return block;
}
const web = serviceBlock("fabswarm-web");
const api = serviceBlock("fabswarm-api");

// The value of `- key: NAME` in one service's envVars, or undefined when the key is absent. `sync` is "false" for dashboard-only values.
function envVar(block: string, name: string): { value?: string; sync?: string } | undefined {
  const lines = block.split(/\r?\n/);
  const at = lines.findIndex((l) => new RegExp(`^\\s*-\\s*key:\\s*${name}\\s*$`).test(l));
  if (at < 0) return undefined;
  const out: { value?: string; sync?: string } = {};
  for (const l of lines.slice(at + 1)) {
    if (/^\s*-\s*key:/.test(l)) break;
    const m = /^\s*(value|sync):\s*"?([^"#]*?)"?\s*(#.*)?$/.exec(l);
    if (m) out[m[1] as "value" | "sync"] = m[2];
  }
  return out;
}

describe("render.yaml, the public Render blueprint", () => {
  it("has exactly two web services: a free website with no disk, and a starter API with a 1 GB disk at /var/data", () => {
    expect(yaml.match(/^\s*-\s*type:/gm)).toHaveLength(2);
    expect(yaml.match(/^\s*-\s*type:\s*web\s*$/gm)).toHaveLength(2);
    expect(web).toMatch(/^\s*plan:\s*free\s*$/m);
    expect(web).not.toMatch(/^\s*disk:/m);
    expect(api).toMatch(/^\s*plan:\s*starter\s*$/m);
    expect(api).toMatch(/^\s*mountPath:\s*\/var\/data\s*$/m);
    expect(api).toMatch(/^\s*sizeGB:\s*1\s*$/m);
  });

  it("never mentions the control panel, the faucet or the operator token outside comments, in any YAML spelling", () => {
    expect(stripComments(yaml)).not.toMatch(/PCBX_WEB_CONTROLS|PCBX_DEV_FAUCET|PCBX_OPERATOR_TOKEN/);
  });

  it("claims neither ENS nor x402 in git: those go in the dashboard once the laptop demo runs them", () => {
    expect(stripComments(yaml)).not.toMatch(/PCBX_REGISTRY|PCBX_ENS_|PCBX_PAYMENTS/);
  });

  describe("fabswarm-web", () => {
    it("health-checks a static page, so a slow API or ENS read cannot take the service down", () => {
      expect(web).toMatch(/^\s*healthCheckPath:\s*\/icon\.svg\s*$/m);
    });

    it("keeps the API URLs out of git (set in the dashboard to the API service's Render URL)", () => {
      for (const name of ["PCBX_API_URL", "PCBX_PUBLIC_API_URL"]) {
        expect(envVar(web, name), name).toEqual({ sync: "false" });
      }
    });

    it("caps Node's heap for the 512 MB build", () => {
      expect(web).toMatch(/^\s*buildCommand:.*--max-old-space-size=\d+/m);
    });

    it("builds only what the website needs, with the frozen lockfile", () => {
      expect(web).toMatch(/^\s*buildCommand:.*corepack enable && pnpm install --frozen-lockfile --filter web\.\.\./m);
    });

    it("reads balances from Hedera testnet", () => {
      expect(envVar(web, "PCBX_CHAIN_UNITS")?.value).toBe("hedera");
      expect(envVar(web, "PCBX_CHAIN_RPC_URL")?.value).toBe("https://testnet.hashio.io/api");
    });
  });

  describe("fabswarm-api", () => {
    it("listens on all interfaces and keeps its database on the disk, started by the restore-once script", () => {
      expect(envVar(api, "PCBX_HOST")?.value).toBe("0.0.0.0");
      expect(envVar(api, "PCBX_DB")?.value).toBe("/var/data/live.sqlite");
      expect(api).toMatch(/^\s*startCommand:.*scripts\/render-api-start\.sh/m);
    });

    it("is in chain mode on Hedera testnet with the live contract", () => {
      expect(envVar(api, "PCBX_CHAIN_RPC_URL")?.value).toBe("https://testnet.hashio.io/api");
      expect(envVar(api, "PCBX_JOBBOARD_ADDRESS")?.value).toBe("0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d");
      expect(envVar(api, "PCBX_CHAIN_UNITS")?.value).toBe("hedera");
      expect(envVar(api, "PCBX_CHAIN_START_BLOCK")?.value).toBe("43872549");
    });

    it("health-checks a cheap route, not /health (503 while the indexer lags would fail the deploy)", () => {
      expect(api).toMatch(/^\s*healthCheckPath:\s*\/ledger\/balances\s*$/m);
    });

    it("redeploys only when the API's own code changes, because a deploy stops the old instance (the disk allows one) and a boot needs the RPC", () => {
      const filter = /^\s*buildFilter:\s*\n\s*paths:\s*\n((?:\s*-\s*\S+\s*\n)+)/m.exec(api)?.[1] ?? "";
      const paths = [...filter.matchAll(/-\s*(\S+)/g)].map((m) => m[1]);
      for (const wanted of ["services/api/**", "packages/core/**", "packages/adapter-evm/**", "scripts/render-api-start.sh", "pnpm-lock.yaml"]) {
        expect(paths, wanted).toContain(wanted);
      }
      expect(paths.some((p) => p!.startsWith("web/"))).toBe(false);
    });

    it("builds only the API and its workspace dependencies, with the frozen lockfile", () => {
      expect(api).toMatch(/^\s*buildCommand:.*corepack enable && pnpm install --frozen-lockfile --filter @fabswarm\/api\.\.\./m);
    });
  });
});
