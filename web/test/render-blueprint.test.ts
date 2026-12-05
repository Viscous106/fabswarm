import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// render.yaml is the public deployment: these tests pin the rules in docs/superpowers/specs/2026-12-04-render-deploy-design.md.
// Only the website runs on Render. The API runs on the Hetzner box (deploy/hetzner, guarded by services/api/test/hetzner-compose.test.ts).
const yaml = readFileSync(new URL("../../render.yaml", import.meta.url), "utf8");
const stripComments = (s: string) => s.replace(/#.*$/gm, "");

// The value of `- key: NAME` in the envVars list, or undefined when the key is absent. `sync` is "false" for dashboard-only values.
function envVar(name: string): { value?: string; sync?: string } | undefined {
  const lines = yaml.split(/\r?\n/);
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
  it("is a single free web service named fabswarm-web, with no disk and no paid plan", () => {
    expect(yaml.match(/^\s*-\s*type:/gm)).toHaveLength(1);
    expect(yaml).toMatch(/^\s*-\s*type:\s*web\s*$/m);
    expect(yaml).toMatch(/^\s*name:\s*fabswarm-web\s*$/m);
    expect(yaml).toMatch(/^\s*plan:\s*free\s*$/m);
    expect(yaml).not.toMatch(/^\s*disk:/m);
    expect(yaml).not.toMatch(/^\s*plan:\s*(?!free\b)\S+/m);
  });

  it("never mentions the faucet or the operator token outside comments, in any YAML spelling", () => {
    expect(stripComments(yaml)).not.toMatch(/PCBX_DEV_FAUCET|PCBX_OPERATOR_TOKEN/);
  });

  it("turns the control panel on only behind its access code, its API token and a secret file for the client key, none of them stored in git", () => {
    expect(envVar("PCBX_WEB_CONTROLS")?.value).toBe("1");
    expect(envVar("PCBX_CONTROL_CODE")).toEqual({ sync: "false" }); // the access code: asked for in the dashboard, never a value here
    expect(envVar("PCBX_API_TOKEN")).toEqual({ sync: "false" }); // the box API's write token
    expect(envVar("PCBX_SESSION_SECRET")).toEqual({ sync: "false" }); // signs the session cookies; fixed, so a free-plan restart does not log every judge out
    const envFile = envVar("PCBX_ENV_FILE")?.value ?? "";
    expect(envFile).toMatch(/^\/etc\/secrets\/[\w.-]+$/); // Render mounts a Secret File here; the key is in that file, not in this one
    expect(stripComments(yaml)).not.toMatch(/0x[0-9a-fA-F]{64}\b/); // no private key anywhere in the blueprint
    expect(stripComments(yaml)).not.toMatch(/PCBX_KEY_/); // the key's name only ever appears inside the secret file
  });

  it("gives the panel the same public chain settings the API runs on", () => {
    expect(envVar("PCBX_JOBBOARD_ADDRESS")?.value?.toLowerCase()).toBe("0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d");
    expect(envVar("PCBX_CHAIN_START_BLOCK")?.value).toBe("43872549");
  });

  it("health-checks a static page, so a slow API or ENS read cannot take the service down", () => {
    expect(yaml).toMatch(/^\s*healthCheckPath:\s*\/icon\.svg\s*$/m);
  });

  it("claims neither ENS nor x402 in git: those go in the dashboard once the demo runs them", () => {
    expect(stripComments(yaml)).not.toMatch(/PCBX_REGISTRY|PCBX_ENS_|PCBX_PAYMENTS/);
  });

  it("keeps the API URLs (the tunnel URL from the Hetzner box) out of git", () => {
    for (const name of ["PCBX_API_URL", "PCBX_PUBLIC_API_URL"]) {
      expect(envVar(name), name).toEqual({ sync: "false" });
    }
  });

  it("caps Node's heap for the 512 MB build", () => {
    expect(yaml).toMatch(/^\s*buildCommand:.*--max-old-space-size=\d+/m);
  });

  it("builds only what the website needs, with the frozen lockfile", () => {
    expect(yaml).toMatch(/^\s*buildCommand:.*corepack enable && pnpm install --frozen-lockfile --filter web\.\.\./m);
  });

  it("reads balances from Hedera testnet", () => {
    expect(envVar("PCBX_CHAIN_UNITS")?.value).toBe("hedera");
    expect(envVar("PCBX_CHAIN_RPC_URL")?.value).toBe("https://testnet.hashio.io/api");
  });
});
