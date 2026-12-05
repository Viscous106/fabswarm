// Guards on the SHAPE of scripts/demo.sh for the things a real run proved and a refactor could silently undo. The flow itself is
// verified by real runs (make demo, make demo-chain + make autopilot-chain); these read the script text only (Windows-safe).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const text = readFileSync(fileURLToPath(new URL("../demo.sh", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
const lines = text.split("\n");
const code = lines.filter((l) => !l.trimStart().startsWith("#"));
const branch = (from: RegExp, to: RegExp): string[] => {
  const a = code.findIndex((l) => from.test(l));
  const b = code.findIndex((l, i) => i > a && to.test(l));
  expect(a, String(from)).toBeGreaterThanOrEqual(0);
  expect(b, String(to)).toBeGreaterThan(a);
  return code.slice(a, b);
};
const external = () => branch(/^if \[ -n "\$EXTERNAL" \]; then/, /^elif \[ -n "\$\{PCBX_CHAIN:-\}" \]; then/);
const local = () => branch(/^elif \[ -n "\$\{PCBX_CHAIN:-\}" \]; then/, /^else$/);

describe("demo.sh chain modes", () => {
  test("PCBX_CHAIN_START_BLOCK reaches every chain-mode process (CHAIN_ENV), not the API alone", () => {
    expect(code.filter((l) => /API_EXTRA\+=\(PCBX_CHAIN_START_BLOCK/.test(l))).toEqual([]);
    for (const b of [external(), local()]) expect(b.some((l) => /^\s*CHAIN_ENV=\(.*PCBX_CHAIN_START_BLOCK="\$CHAIN_START"/.test(l))).toBe(true);
    // start() hands CHAIN_ENV to every service, the website included
    expect(code.some((l) => /\$\{CHAIN_ENV\[@\]\+/.test(l) && /exec env -i/.test(l))).toBe(true);
  });

  test("the start block is written into .env.chain in both modes (from the same variables the services get)", () => {
    expect(external().some((l) => /write_env_chain "\$\{ENV_CHAIN_VARS\[@\]\}"/.test(l))).toBe(true);
    expect(external().some((l) => /ENV_CHAIN_VARS=\(.*CHAIN_ENV\[@\]/.test(l))).toBe(true);
    expect(local().some((l) => /write_env_chain "\$\{CHAIN_ENV\[@\]\}"/.test(l))).toBe(true);
  });

  test("on an existing chain PCBX_ESCROW_ADDRESS and PCBX_RATINGS_ADDRESS reach every service and .env.chain when set", () => {
    const b = external().join("\n");
    expect(b).toMatch(/for v in PCBX_ESCROW_ADDRESS PCBX_RATINGS_ADDRESS; do\n\s*\[ -z "\$\{!v:-\}" \] \|\| \{ CHAIN_ENV\+=\("\$v=\$\{!v\}"\); ENV_CHAIN_VARS\+=\("\$v=\$\{!v\}"\); \}/);
  });

  test("the local anvil start block is the deployment block chain-setup printed, passed explicitly", () => {
    const b = local().join("\n");
    expect(b).toMatch(/CHAIN_START="\$\(sed -n 's\/\^PCBX_CHAIN_START_BLOCK=/);
    expect(b).toMatch(/PCBX_CHAIN_START_BLOCK="\$CHAIN_START"/);
  });

  test("external mode: a persistent database per chain and contract, unless DEMO_DB says otherwise", () => {
    const b = external().join("\n");
    expect(b).toMatch(/DB="data\/api-chain-\$CHAIN_ID-\$CHAIN_ADDRESS\.sqlite"/);
    expect(b).toMatch(/\[ -n "\$\{DEMO_DB:-\}" \] \|\|/);
  });

  test("the registry is seeded BEFORE the wait for the indexer, in both chain modes", () => {
    for (const b of [external(), local()]) {
      const anyAnswer = b.findIndex((l) => /^\s*wait_for_any /.test(l));
      const seed = b.findIndex((l) => /scripts\/src\/seed\.ts/.test(l));
      const indexed = b.findIndex((l) => /^\s*wait_indexed /.test(l));
      expect(anyAnswer).toBeGreaterThanOrEqual(0);
      expect(seed).toBeGreaterThan(anyAnswer);
      expect(indexed).toBeGreaterThan(seed);
      expect(b.some((l) => /wait_for "\$PCBX_API_URL\/health"/.test(l))).toBe(false); // the old wait-for-200-then-seed
    }
  });

  test("the any-status wait does not use -f (a 503 is an answer)", () => {
    const fn = code.find((l) => l.startsWith("wait_for_any()")) ?? "";
    expect(fn).toMatch(/curl -s -o \/dev\/null/);
    expect(fn).not.toMatch(/curl -[a-z]*f/);
  });
});

describe("demo.sh state and hints", () => {
  test("the verifier and manufacturers are waited for while their process lives, not a fixed 20 s (a first board read on a days-old live contract took 35 s)", () => {
    for (const [name, port] of [["verifier", 8788], ["mill", 8791], ["sim", 8792]] as const) {
      const at = code.findIndex((l) => new RegExp(`^start ${name} `).test(l));
      expect(at, name).toBeGreaterThanOrEqual(0);
      expect(code.slice(at + 1).some((l) => new RegExp(`^${name.toUpperCase()}_PID="\\$LAST_PID"`).test(l)), name).toBe(true);
      expect(code.some((l) => new RegExp(`wait_for_any http://localhost:${port}/health \\d+ "\\$${name.toUpperCase()}_PID"`).test(l)), name).toBe(true);
      expect(code.some((l) => new RegExp(`wait_for http://localhost:${port}/health`).test(l)), name).toBe(false);
    }
  });

  test("the verifier is started with a state file in every mode", () => {
    const v = code.find((l) => /^start verifier /.test(l)) ?? "";
    expect(v).toMatch(/PCBX_VERIFIER_STATE_FILE="\$VERIFIER_STATE"/);
    expect(code.some((l) => /^VERIFIER_STATE="\$\{PCBX_VERIFIER_STATE_FILE:-\$LOG_DIR\//.test(l))).toBe(true);
    expect(external().some((l) => /VERIFIER_STATE="\$\{DB%\.sqlite\}/.test(l))).toBe(true);
  });

  test("the port-in-use hint proposes a computed free port, never the fixed one the Makefile already holds", () => {
    const hint = code.find((l) => /already in use/.test(l)) ?? "";
    expect(hint).toMatch(/PCBX_API_PORT=\$\(free_port\)/);
    expect(hint).not.toMatch(/PCBX_API_PORT=\d/);
  });
});

describe("demo.sh: the mill can be a real machine, the cheater never is", () => {
  test("PCBX_MILL_MACHINE switches the honest mill from --simulate to --machine, and requires a machine config", () => {
    expect(code.some((l) => /MILL_ARGS=\(--machine "\$PCBX_MILL_MACHINE"\)/.test(l))).toBe(true);
    expect(code.some((l) => /PCBX_MACHINE_CONFIG/.test(l) && /needs PCBX_MACHINE_CONFIG/.test(l))).toBe(true);
    expect(code.some((l) => /^start mill /.test(l) && /"\$\{MILL_ARGS\[@\]\}"/.test(l))).toBe(true);
    expect(code.some((l) => /^start mill /.test(l) && /\$\{MILL_ENV\[@\]\+/.test(l))).toBe(true);
  });

  test("the cheating sim always stays --simulate --cheat (a real machine is always honest)", () => {
    const sim = code.filter((l) => /^start sim /.test(l));
    expect(sim).toHaveLength(1);
    expect(sim[0]).toMatch(/--simulate --cheat/);
    expect(sim[0]).not.toMatch(/MILL_ARGS|--machine/);
  });
});

// DEMO_REMOTE_API: the laptop runs only the agents against the public API on the Hetzner box (docs/HOSTING.md, "Posting a job from the public site").
// The remote branch of the external chain setup: from `if [ -n "$REMOTE_API" ]; then` (the one that says "the API is REMOTE") to its `else`, and the else part to its `fi`.
function remoteBranch(): { remote: string[]; local: string[] } {
  const ext = external();
  const say = ext.findIndex((l) => /the API is REMOTE/.test(l));
  expect(say, "the remote branch's message").toBeGreaterThan(0);
  const at = ext.slice(0, say).map((l, i) => [l, i] as const).filter(([l]) => /^\s*if \[ -n "\$REMOTE_API" \]; then/.test(l)).at(-1)![1];
  const els = ext.findIndex((l, i) => i > say && /^\s*else\s*$/.test(l));
  const fi = ext.findIndex((l, i) => i > els && /^\s*fi\s*$/.test(l));
  return { remote: ext.slice(at, els), local: ext.slice(els, fi) };
}

describe("demo.sh: DEMO_REMOTE_API runs the agents against a remote API", () => {
  const remote = () => {
    const a = code.findIndex((l) => /^REMOTE_API=/.test(l));
    const b = code.findIndex((l, i) => i > a && /^fi$/.test(l));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThan(a);
    return code.slice(a, b + 1).join("\n");
  };

  test("it needs the external chain, an https URL (or localhost) and the write token, and exports the remote URL as the API", () => {
    const b = remote();
    expect(b).toMatch(/\[ -n "\$EXTERNAL" \] \|\| \{ echo "DEMO_REMOTE_API only works on the external chain/);
    expect(b).toMatch(/case "\$REMOTE_API" in https:\/\/\*\|/);
    expect(b).toMatch(/\[ -n "\$\{PCBX_API_TOKEN:-\}" \] \|\| \{ echo "DEMO_REMOTE_API needs PCBX_API_TOKEN/);
    expect(b).toMatch(/export PCBX_API_URL="\$\{REMOTE_API%\/\}"/);
  });

  test("the token reaches the children only in remote mode, so a local run never hands it to anything", () => {
    const start = code.find((l) => /exec env -i/.test(l)) ?? "";
    expect(start).toMatch(/\$\{REMOTE_API:\+\$\{PCBX_API_TOKEN:\+PCBX_API_TOKEN="\$PCBX_API_TOKEN"\}\}/);
    // nowhere else is the token read or passed on (echo lines only name it)
    expect(code.filter((l) => /PCBX_API_TOKEN/.test(l) && !/REMOTE_API/.test(l) && !/^\s*\[ -n "\$\{PCBX_API_TOKEN/.test(l) && !/^\s*echo /.test(l) && !/UPLOAD_CODE|^\s*\[ -n "\$REMOTE_API" \]|Authorization: Bearer/.test(l))).toEqual([]);
  });

  test("in remote mode no API starts here, nothing is seeded, no website, and the port-in-use check is skipped", () => {
    const { remote, local } = remoteBranch();
    expect(remote.some((l) => /start api|seed\.ts|wait_indexed/.test(l))).toBe(false); // the remote branch starts, seeds and indexes nothing
    expect(local.some((l) => /start api/.test(l))).toBe(true); // the local branch still does
    expect(local.some((l) => /seed\.ts/.test(l))).toBe(true);
    expect(code.some((l) => /DEMO_NO_WEB:-\}" \] && \[ -z "\$REMOTE_API" \]/.test(l))).toBe(true);
    expect(code.some((l) => /\[ -z "\$REMOTE_API" \] && curl -s -o \/dev\/null -m 2 "\$PCBX_API_URL\/health"/.test(l))).toBe(true);
  });

  test("the URL pattern admits https or a real loopback host only: not http://localhost.evil.example or http://127.0.0.1.evil.example", () => {
    const line = code.find((l) => /case "\$REMOTE_API" in/.test(l)) ?? "";
    expect(line).toMatch(/https:\/\/\*\|http:\/\/localhost\|http:\/\/localhost:\*\|http:\/\/localhost\/\*\|http:\/\/127\.0\.0\.1\|http:\/\/127\.0\.0\.1:\*\|http:\/\/127\.0\.0\.1\/\*\) ;;/);
    expect(line).not.toMatch(/http:\/\/localhost\*|http:\/\/127\.0\.0\.1\*/);
  });

  test("the remote preflight needs a real 2xx (not any answer), the same contract the agents will use, and a token the API accepts", () => {
    const b = remoteBranch().remote.join("\n");
    expect(b).toMatch(/wait_for "\$PCBX_API_URL\/ledger\/balances"/); // wait_for is curl -sf; wait_for_any would accept a Cloudflare error page
    expect(b).not.toMatch(/wait_for_any/);
    expect(b).toMatch(/\/health/);
    expect(b).toMatch(/\$CHAIN_ADDRESS/); // compared with the contract the remote API reports
    expect(b).toMatch(/Authorization: Bearer \$PCBX_API_TOKEN/);
    expect(b).toMatch(/\$PCBX_API_URL\/files/); // one real test upload
    expect(b).toMatch(/refused the write token/);
  });
});

