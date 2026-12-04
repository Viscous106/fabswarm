// The keys file holds keys only. Chain settings in it would silently turn a later `make demo` / `make autopilot` into a run on a
// real chain (the autopilot merges the file and would pay the bounty from the client key, the seed would skip the faucet), so
// demo.sh, seed.ts, autopilot.ts and external-check.ts all refuse them there. The shell environment (and a file the user
// loads explicitly into it) stays the way to set them.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync, copyFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { chainVarsInKeysText, keysFileRefusal } from "../src/chain-env.ts";
import { generateEnv, parseActors, parseEnv } from "../src/keys.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const bashTest = process.platform === "win32" ? test.skip : test; // demo.sh is a bash script
const envText = generateEnv();
const keys = () => parseActors(parseEnv(envText), "fabswarm.eth");
const dir = mkdtempSync(join(tmpdir(), "fabswarm-chain-env-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (name: string, extra: string) => {
  const f = join(dir, name);
  writeFileSync(f, `${envText}\n${extra}\n`, { mode: 0o600 });
  return f;
};
const base = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: tmpdir() };
const noKeyLeak = (text: string) => { for (const x of keys()) expect(text).not.toContain(x.key.slice(2)); };

describe("chainVarsInKeysText", () => {
  test("finds every PCBX_CHAIN_* and the contract address; keys, the operator token and the explorer template are fine", () => {
    const text = `${envText}\nPCBX_EXPLORER_TX_URL=https://x/{tx}\nPCBX_CHAIN_UNITS=hedera\nPCBX_JOBBOARD_ADDRESS=0xabc\nPCBX_CHAIN_ID=296\nPCBX_CHAIN_RPC_URL=https://h/api\n`;
    expect(chainVarsInKeysText(text)).toEqual(["PCBX_CHAIN_ID", "PCBX_CHAIN_RPC_URL", "PCBX_CHAIN_UNITS", "PCBX_JOBBOARD_ADDRESS"]);
    expect(chainVarsInKeysText(envText)).toEqual([]);
  });

  // bash SOURCES the keys file, so anything bash would set must be seen, however it is spelled
  test.each([
    ["an empty value (it would shadow the shell)", "PCBX_CHAIN_ID="],
    ["`export`", "export PCBX_CHAIN_ID=296"],
    ["`export` with extra blanks and a tab", "  export \t PCBX_CHAIN_ID=296"],
    ["leading and trailing blanks and tabs", "\t  PCBX_CHAIN_ID=296 \t"],
    ["a double-quoted value", 'PCBX_CHAIN_ID="296"'],
    ["a single-quoted value", "PCBX_CHAIN_ID='296'"],
    ["a quoted empty value", 'export PCBX_CHAIN_ID=""'],
    ["spaces around the name", "PCBX_CHAIN_ID =296"],
  ])("refuses %s", (_l, line) => {
    expect(chainVarsInKeysText(`${envText}\n${line}\n`)).toEqual(["PCBX_CHAIN_ID"]);
    expect(chainVarsInKeysText(`${envText}\n${line}\n`.replace(/\n/g, "\r\n"))).toEqual(["PCBX_CHAIN_ID"]); // CRLF too
    expect(chainVarsInKeysText(`${envText}\n${line}`)).toEqual(["PCBX_CHAIN_ID"]); // no final newline
  });

  test("comments, blank lines, other variables and look-alikes are not chain settings", () => {
    const text = ["# export PCBX_CHAIN_ID=296", "   # PCBX_JOBBOARD_ADDRESS=0x1", "", "export PCBX_OPERATOR_TOKEN=abc", "MY_PCBX_CHAIN_ID=1", "PCBX_CHAINS=2", "PCBX_JOBBOARD_ADDRESS_NOTE=3"].join("\n");
    expect(chainVarsInKeysText(text)).toEqual([]);
  });

  test("the message names the variables and the file and says where to put them, and never shows a value", () => {
    const m = keysFileRefusal("/x/.env.local", ["PCBX_CHAIN_RPC_URL", "PCBX_CHAIN_ID"]);
    expect(m).toContain("PCBX_CHAIN_RPC_URL");
    expect(m).toContain("PCBX_CHAIN_ID");
    expect(m).toContain("/x/.env.local");
    expect(m).toMatch(/keys file/);
    expect(m).toMatch(/shell|\.env\.hedera/);
  });
});

describe("the scripts refuse chain settings in the keys file (before any network)", () => {
  const f = () => file("keys-with-chain", "PCBX_CHAIN_RPC_URL=https://secret-key@host/api\nPCBX_CHAIN_ID=296");
  const run = (script: string, args: string[], env: Record<string, string>) =>
    spawnSync("node", [script, ...args], { cwd: ROOT, env: { ...base, PCBX_API_URL: "http://127.0.0.1:1", ...env }, encoding: "utf8", timeout: 30_000 });

  for (const [name, script, args] of [
    ["seed.ts", "scripts/src/seed.ts", []],
    ["autopilot.ts", "scripts/src/autopilot.ts", []],
    ["external-check.ts", "scripts/src/external-check.ts", ["--config-only"]],
    ["chain-env.ts (what demo.sh runs)", "scripts/src/chain-env.ts", []],
  ] as const) {
    test(`${name}: exit 1 naming the variable and the keys file; no value, no key`, () => {
      const r = run(script, [...args], { PCBX_ENV_FILE: f() });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/PCBX_CHAIN_RPC_URL/);
      expect(r.stderr).toMatch(/PCBX_CHAIN_ID/);
      expect(r.stderr).toMatch(/keys file/);
      expect(r.stderr).not.toContain("secret-key");
      noKeyLeak(r.stdout + r.stderr);
    });
  }

  // every spelling bash would accept, through the real scripts (they must not be fooled by what parseEnv would key differently)
  const spellings: [string, (t: string) => string][] = [
    ["export", (t) => `${t}\nexport PCBX_CHAIN_RPC_URL=https://h/api\n`],
    ["leading and trailing blanks and tabs", (t) => `${t}\n\t  PCBX_CHAIN_RPC_URL=https://h/api \t\n`],
    ["CRLF line endings", (t) => `${t}\nPCBX_CHAIN_RPC_URL=https://h/api\n`.replace(/\n/g, "\r\n")],
    ["a quoted value", (t) => `${t}\nPCBX_CHAIN_RPC_URL="https://h/api"\n`],
    ["an empty value", (t) => `${t}\nPCBX_CHAIN_RPC_URL=\n`],
    ["export, a tab and a single-quoted empty value", (t) => `${t}\nexport\tPCBX_CHAIN_RPC_URL=''\n`],
  ];
  for (const [label, make] of spellings) {
    for (const [name, script, args] of [
      ["seed.ts", "scripts/src/seed.ts", []],
      ["autopilot.ts", "scripts/src/autopilot.ts", []],
      ["external-check.ts", "scripts/src/external-check.ts", ["--config-only"]],
    ] as const) {
      test(`${name} refuses ${label}`, () => {
        const f2 = join(dir, `keys-${name}-${label.replace(/\W+/g, "-")}`);
        writeFileSync(f2, make(envText), { mode: 0o600 });
        const r = run(script, [...args], { PCBX_ENV_FILE: f2 });
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/PCBX_CHAIN_RPC_URL is set in the keys file/);
        noKeyLeak(r.stdout + r.stderr);
      });
    }
    bashTest(`demo.sh (phase 1) refuses ${label}, before Docker`, () => {
      const f2 = join(dir, `keys-demo-${label.replace(/\W+/g, "-")}`);
      writeFileSync(f2, make(envText), { mode: 0o600 });
      const r = spawnSync("bash", ["scripts/demo.sh"], { cwd: ROOT, env: { ...base, PCBX_ENV_FILE: f2 }, encoding: "utf8", timeout: 30_000 });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/PCBX_CHAIN_RPC_URL is set in the keys file/);
      expect(r.stderr).not.toMatch(/pipeline image/i);
    });
  }

  test("allowed: a clean keys file (only PCBX_KEY_* and the token, comments, CRLF) passes every guard", () => {
    for (const [label, text] of [["plain", envText], ["CRLF", `# keys\n${envText}`.replace(/\n/g, "\r\n")], ["comments about chains", `${envText}\n# PCBX_CHAIN_RPC_URL goes in the shell, not here\n# export PCBX_CHAIN_ID=296\n`]] as const) {
      const f2 = join(dir, `keys-ok-${label.replace(/\W+/g, "-")}`);
      writeFileSync(f2, text, { mode: 0o600 });
      expect(run("scripts/src/chain-env.ts", [], { PCBX_ENV_FILE: f2 }).status, label).toBe(0);
      expect(run("scripts/src/external-check.ts", ["--config-only"], { PCBX_ENV_FILE: f2, PCBX_CHAIN_RPC_URL: "http://127.0.0.1:1", PCBX_JOBBOARD_ADDRESS: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", PCBX_CHAIN_UNITS: "native" }).status, label).toBe(0);
    }
  });

  test("allowed: the same settings in the shell environment get past the refusal in seed.ts and autopilot.ts", () => {
    const clean = file("keys-clean", "");
    const shell = { PCBX_ENV_FILE: clean, PCBX_CHAIN_RPC_URL: "http://127.0.0.1:1", PCBX_JOBBOARD_ADDRESS: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", PCBX_CHAIN_UNITS: "scaled" };
    for (const script of ["scripts/src/seed.ts", "scripts/src/autopilot.ts"]) {
      const r = run(script, [], shell);
      expect(r.status, script).toBe(1); // nothing listens: it fails later, on the network
      expect(r.stderr, script).not.toMatch(/keys file/);
    }
    expect(run("scripts/src/chain-env.ts", [], { PCBX_ENV_FILE: clean }).status).toBe(0);
  });
});

describe("demo.sh", () => {
  for (const [label, mode] of [["phase 1", {}], ["local chain", { PCBX_CHAIN: "1" }], ["external", { PCBX_CHAIN_EXTERNAL: "1" }]] as const) {
    bashTest(`${label}: refuses chain settings in the keys file before Docker, anvil or anything else`, () => {
      const r = spawnSync("bash", ["scripts/demo.sh"], { cwd: ROOT, env: { ...base, PCBX_ENV_FILE: file("keys-demo", "PCBX_CHAIN_ID=296"), ...mode }, encoding: "utf8", timeout: 30_000 });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/PCBX_CHAIN_ID/);
      expect(r.stderr).toMatch(/keys file/);
      expect(r.stderr).not.toMatch(/pipeline image|anvil|forge/i);
    });
  }

  // cleanup removes only what THIS run wrote: a second run that stops at the port check must not delete the running stack's .env.chain
  describe("cleanup of .env.chain", () => {
    let server: Server;
    let port: number;
    let root: string;
    beforeAll(async () => {
      server = createServer((_q, res) => res.end("{}"));
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      port = (server.address() as { port: number }).port;
      root = join(dir, "root");
      mkdirSync(join(root, "scripts"), { recursive: true });
      copyFileSync(join(ROOT, "scripts/demo.sh"), join(root, "scripts/demo.sh"));
      if (process.platform !== "win32") symlinkSync(join(ROOT, "scripts/src"), join(root, "scripts/src"));
      mkdirSync(join(root, "bin"));
      writeFileSync(join(root, "bin/docker"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(root, "bin/docker"), 0o755);
    });
    afterAll(() => server.close());

    for (const [label, mode] of [["external", { PCBX_CHAIN_EXTERNAL: "1", PCBX_CHAIN_RPC_URL: "http://127.0.0.1:1", PCBX_JOBBOARD_ADDRESS: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", PCBX_CHAIN_UNITS: "native", PCBX_CHAIN_START_BLOCK: "5" }], ["local chain", { PCBX_CHAIN: "1" }]] as const) {
      bashTest(`${label}: a run that exits at the port check leaves another run's .env.chain alone`, async () => {
        const mine = join(root, ".env.chain");
        writeFileSync(mine, "PCBX_CHAIN_RPC_URL=http://other-run\n");
        // async: the stand-in API above lives in this process and must be able to answer while demo.sh runs
        const child = spawn("bash", [join(root, "scripts/demo.sh")], {
          cwd: root,
          env: { ...base, PATH: `${join(root, "bin")}${delimiter}${base.PATH}`, PCBX_ENV_FILE: file("keys-clean2", ""), PCBX_API_PORT: String(port), ...mode },
        });
        let stderr = "";
        child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
        const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
        expect(code).toBe(1);
        expect(stderr).toMatch(/already in use/);
        expect(existsSync(mine)).toBe(true);
      }, 30_000);
    }
  });
});
