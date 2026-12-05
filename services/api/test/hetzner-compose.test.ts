// deploy/hetzner: the API and a Cloudflare quick tunnel as their own Docker project on mergit's shared Hetzner box.
// The assistant cannot run Docker, so these text tests pin the rules in docs/superpowers/specs/2026-12-04-hetzner-api-design.md:
// nothing published to the host, nothing shared with mergit, both containers capped, no keys in the image.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(new URL(`../../../deploy/hetzner/${file}`, import.meta.url), "utf8");
const stripComments = (s: string) => s.replace(/#.*$/gm, "");
const compose = stripComments(read("compose.yaml"));
const dockerfile = stripComments(read("Dockerfile"));
const ignore = stripComments(read("Dockerfile.dockerignore"));
const count = (re: RegExp) => compose.match(re)?.length ?? 0;

describe("deploy/hetzner", () => {
  it("is its own compose project and publishes nothing to the host or to mergit", () => {
    expect(compose).toMatch(/^name:\s*fabswarm\s*$/m);
    expect(compose).not.toMatch(/^\s*ports:/m);
    expect(compose).not.toMatch(/network_mode|privileged|docker\.sock|env_file|^\s*pid:|^\s*ipc:/m);
    expect(compose).not.toMatch(/^\s*-\s*(\.{0,2}\/|~)\S*:/m); // no host-path bind mount
    expect(compose).not.toMatch(/^\s*networks:|external:|cap_add|volumes_from|driver_opts|devices:|sysctls:/m); // never joins mergit's network, no extra powers
    expect(compose.match(/^  [a-z][\w-]*:\s*$/gm)?.filter((s) => !/^  (api|tunnel):/.test(s)).filter((s) => !/^  (api-data):/.test(s))).toEqual([]); // only api, tunnel, the api-data volume
  });

  it("runs a prebuilt local image and never builds or pulls the API on the shared box", () => {
    expect(compose).toMatch(/^\s*image:\s*fabswarm-api:local\s*$/m);
    expect(compose).toMatch(/^\s*pull_policy:\s*never\s*$/m);
    expect(compose).not.toMatch(/^\s*build:/m);
  });

  it("caps both containers so mergit wins any fight over RAM, CPU and disk", () => {
    expect(count(/^\s*mem_limit:/gm)).toBe(2);
    expect(compose).toMatch(/^\s*mem_limit:\s*768m\s*$/m);
    expect(compose).toMatch(/^\s*mem_limit:\s*128m\s*$/m); // the tunnel: 64m was a guess, 128m costs nothing
    expect(count(/^\s*cpus:/gm)).toBe(2);
    expect(compose).toMatch(/^\s*cpus:\s*1\.0\s*$/m);
    expect(compose).toMatch(/^\s*cpus:\s*0\.25\s*$/m);
    expect(count(/^\s*oom_score_adj:\s*500\s*$/gm)).toBe(2);
    expect(count(/^\s*restart:\s*unless-stopped\s*$/gm)).toBe(2);
    expect(count(/^\s*max-size:\s*"?10m"?\s*$/gm)).toBe(2);
    expect(count(/^\s*max-file:\s*"?3"?\s*$/gm)).toBe(2);
    expect(compose).toMatch(/^\s*pids_limit:\s*200\s*$/m);
  });

  it("the tunnel reaches the API only over the project's own network", () => {
    expect(compose).toMatch(/tunnel --no-autoupdate --url http:\/\/api:8790/);
  });

  it("the API is in chain mode on the live contract, health-checks a cheap route, and has no write switches", () => {
    expect(compose).toMatch(/PCBX_CHAIN_RPC_URL:\s*https:\/\/testnet\.hashio\.io\/api/);
    expect(compose).toMatch(/PCBX_JOBBOARD_ADDRESS:\s*"?0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d"?/);
    expect(compose).toMatch(/PCBX_CHAIN_UNITS:\s*"?hedera"?/);
    expect(compose).toMatch(/PCBX_CHAIN_START_BLOCK:\s*"?43872549"?/);
    expect(compose).toMatch(/PCBX_HOST:\s*"?0\.0\.0\.0"?/);
    expect(compose).toMatch(/PCBX_DB:\s*"?\/data\/live\.sqlite"?/);
    expect(compose).toMatch(/PCBX_READ_ONLY:\s*"1"/); // the public API refuses every write: nobody can fill mergit's disk through POST /files
    expect(compose).toMatch(/\/ledger\/balances/);
    expect(compose).not.toMatch(/\/health/);
    for (const text of [compose, dockerfile]) expect(text).not.toMatch(/PCBX_DEV_FAUCET|PCBX_OPERATOR_TOKEN|PCBX_WEB_CONTROLS/);
  });

  it("the write token comes from the box's .env, never from this file", () => {
    expect(compose).toMatch(/PCBX_WRITE_TOKEN:\s*\$\{PCBX_WRITE_TOKEN:\?[^}]+\}/); // required, interpolated, no default
    expect(compose).not.toMatch(/PCBX_WRITE_TOKEN:\s*["']?[A-Za-z0-9_\-]{8,}/); // not a literal value
    expect(compose).not.toMatch(/PCBX_WRITE_TOKEN:-/); // no default token either
    const hosting = readFileSync(new URL("../../../docs/HOSTING.md", import.meta.url), "utf8");
    expect(hosting).toMatch(/chmod 600 \.env/);
  });

  it("the image build installs only the API's dependencies and never copies keys", () => {
    for (const entry of [".env*", "node_modules", ".git", "rough", "data", ".claude", ".mcp.json"]) expect(ignore.split(/\r?\n/).map((l) => l.trim())).toContain(entry);
    expect(dockerfile).toMatch(/pnpm install --frozen-lockfile --filter @fabswarm\/api\.\.\./);
    expect(dockerfile).not.toMatch(/\.env/);
    expect(dockerfile).toMatch(/^USER node\s*$/m); // the API never runs as root
  });

  it("the runbook builds from the commit, on the laptop, and never builds on the shared box", () => {
    const hosting = readFileSync(new URL("../../../docs/HOSTING.md", import.meta.url), "utf8");
    expect(hosting).toMatch(/git archive HEAD/);
    expect(hosting).toMatch(/docker save fabswarm-api:local/);
    expect(hosting).not.toMatch(/docker compose (up -d )?--build|docker compose build/);
    expect(hosting).toMatch(/COMPOSE_/); // check no COMPOSE_PROJECT_NAME / COMPOSE_FILE override before touching the box
    expect(hosting).toMatch(/rm -f snapshot\.sqlite/); // VACUUM INTO refuses an existing file
  });
});
