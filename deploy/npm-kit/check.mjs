// Starts the built kit (deploy/npm-kit/main.js) the way an MCP client would, over stdio, in chain mode on the live market, and checks that it answers
// `initialize` and lists every tool the kit's MCP server registers (TOOL_NAMES in packages/agent-kit/src/server.ts). Run after build.mjs and before
// `npm publish`:  node deploy/npm-kit/check.mjs [--api <url>]
// The bundle's external packages (viem, zod, the MCP SDK) are found through a temporary node_modules link to the kit's own, so this needs `pnpm install` at the root.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const die = (msg) => (console.error(`FAIL: ${msg}`), process.exit(1));
if (!existsSync(join(here, "main.js"))) die("deploy/npm-kit/main.js is missing: run `node deploy/npm-kit/build.mjs` first");
const serverSrc = readFileSync(join(root, "packages", "agent-kit", "src", "server.ts"), "utf8");
const expected = [...(/export const TOOL_NAMES = \[([\s\S]*?)\] as const/.exec(serverSrc)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
if (expected.length === 0) die("could not read TOOL_NAMES from packages/agent-kit/src/server.ts");
const api = process.argv.includes("--api") ? process.argv[process.argv.indexOf("--api") + 1] : process.env.PCBX_API_URL;
if (!api) die("give the public API URL: --api https://<tunnel>.trycloudflare.com");

const tmp = mkdtempSync(join(tmpdir(), "fabswarm-kit-check-"));
copyFileSync(join(here, "main.js"), join(tmp, "main.js"));
symlinkSync(join(root, "packages", "agent-kit", "node_modules"), join(tmp, "node_modules"), "dir");
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY, HTTPS_PROXY: process.env.HTTPS_PROXY, HTTP_PROXY: process.env.HTTP_PROXY,
  PCBX_AGENT_KEY: `0x${randomBytes(32).toString("hex")}`, PCBX_KIT_HOME: join(tmp, "home"), PCBX_API_URL: api,
  PCBX_CHAIN_RPC_URL: "https://testnet.hashio.io/api", PCBX_JOBBOARD_ADDRESS: "0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d", PCBX_CHAIN_UNITS: "hedera", PCBX_CHAIN_START_BLOCK: "43872549",
};
const child = spawn(process.execPath, [join(tmp, "main.js")], { env, stdio: ["pipe", "pipe", "pipe"] });
let out = "";
let err = "";
child.stdout.on("data", (d) => (out += d));
child.stderr.on("data", (d) => (err += d));
const send = (o) => child.stdin.write(`${JSON.stringify(o)}\n`);
send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "check", version: "0" } } });
send({ jsonrpc: "2.0", method: "notifications/initialized" });
send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
const timer = setTimeout(() => (child.kill(), die(`no answer in 20 s. stderr: ${err.slice(0, 400)}`)), 20_000);
const poll = setInterval(() => {
  const msgs = out.split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const init = msgs.find((m) => m.id === 1);
  const list = msgs.find((m) => m.id === 2);
  if (!init || !list) return;
  clearTimeout(timer); clearInterval(poll); child.kill();
  const names = list.result.tools.map((t) => t.name);
  if (init.result?.serverInfo?.name !== "fabswarm-agent-kit") die(`unexpected server name ${init.result?.serverInfo?.name}`);
  const missing = expected.filter((n) => !names.includes(n));
  const extra = names.filter((n) => !expected.includes(n));
  if (missing.length || extra.length) die(`tools differ from the kit's TOOL_NAMES: missing ${missing.join(", ") || "none"}; unexpected ${extra.join(", ") || "none"}`);
  if (!/chain mode: chain:296/.test(err)) die(`not in chain mode on 296. stderr: ${err.slice(0, 400)}`);
  console.log(`OK: ${init.result.serverInfo.name} ${init.result.serverInfo.version}, ${names.length} tools (${names.join(", ")}), chain mode on 296`);
  process.exit(0);
}, 200);
