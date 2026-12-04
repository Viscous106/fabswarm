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
