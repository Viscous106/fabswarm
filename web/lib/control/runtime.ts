// The control panel's wiring: env, the client key (read from the env file, handed to the kit, never exported), one
// kit context and one service per server process. Import this only from server components and server actions.
import "server-only";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { chainBalancesFromEnv } from "../chainBalances.ts";
import { api, config } from "../server.ts";
import { createControlLoaders } from "./loaders.ts";
import { envFileCandidates, kitHomeFor } from "./config.ts";
import { newCsrfToken } from "./guard.ts";
import { createUnlock, type Unlock } from "./unlock.ts";
import { clientCtx } from "./ctx.ts";
import { deferredKit, kitFromCtx } from "./kit.ts";
import { parseClientKey, secretsFromEnvText } from "./secrets.ts";
import { createControlService, type ControlService, type Kit } from "./service.ts";

interface Holder {
  service: ControlService;
  kit: Kit | null;
}
const g = globalThis as typeof globalThis & { __fabswarmControl?: Holder; __fabswarmUnlock?: Unlock };

// One failure counter per process, for the same reason as the service: Next may load this module more than once.
export function unlocker(): Unlock {
  return (g.__fabswarmUnlock ??= createUnlock());
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function readEnvFile(): { text: string; path: string } | { error: string } {
  const candidates = envFileCandidates(process.env, process.cwd());
  const path = candidates.find((p) => existsSync(p));
  if (!path) return { error: `no env file with the client key: looked for ${candidates.join(" and ")}. Run \`pnpm keys\`, or set PCBX_ENV_FILE.` };
  try {
    return { text: readFileSync(path, "utf8"), path };
  } catch {
    return { error: `cannot read the env file ${path}` };
  }
}

// One service per process. Next may load this module more than once (dev reloads, separate bundles), so the holder
// lives on globalThis: a second kit context on the same home would supersede the first.
export function controlService(): ControlService {
  if (g.__fabswarmControl) return g.__fabswarmControl.service;
  const secrets: string[] = [];
  // anything secret that reached this process through its own environment is redacted too
  secrets.push(...secretsFromEnvText(Object.entries(process.env).map(([k, v]) => `${k}=${v ?? ""}`).join("\n")));
  const home = kitHomeFor(process.env, () => mkdtempSync(join(tmpdir(), "fabswarm-web-control-")));
  const holder: Holder = { kit: null, service: undefined as unknown as ControlService };
  holder.service = createControlService({
    env: process.env,
    csrfToken: newCsrfToken(),
    secrets,
    now: () => Math.floor(Date.now() / 1000),
    sleep,
    kit: () => {
      if (holder.kit) return holder.kit;
      const file = readEnvFile();
      if ("error" in file) throw new Error(file.error);
      for (const s of secretsFromEnvText(file.text)) if (!secrets.includes(s)) secrets.push(s);
      const key = parseClientKey(file.text);
      if (!key.ok) throw new Error(key.problem);
      // Phase 1: the API's ports. Chain mode (PCBX_CHAIN_RPC_URL + PCBX_JOBBOARD_ADDRESS in this process's env): the chain's, built
      // on first use because they need the node. Either way the key stays in this process.
      const address = privateKeyToAccount(key.key).address.toLowerCase();
      holder.kit = deferredKit(address, async () => kitFromCtx(await clientCtx({ apiUrl: config.apiUrl, env: process.env, key: key.key, home }), config.rootName));
      return holder.kit;
    },
  });
  g.__fabswarmControl = holder;
  return holder.service;
}

// Chain mode: the client's balance is read from the chain through this server's PCBX_CHAIN_RPC_URL, as /flow reads it.
export const controlLoaders = createControlLoaders(api, { rootName: config.rootName, apiUrl: config.apiUrl, chainBalances: chainBalancesFromEnv(process.env) });
