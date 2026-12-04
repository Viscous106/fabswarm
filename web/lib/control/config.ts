// Where the control panel finds its key and its own kit home. Pure: the caller does the file system work.
import { dirname, join, resolve } from "node:path";

// PCBX_ENV_FILE, or the demo's own default: .env.local in the working directory, then one level up (the repo root
// when the website runs from web/).
export function envFileCandidates(env: Record<string, string | undefined>, cwd: string): string[] {
  const explicit = env.PCBX_ENV_FILE?.trim();
  if (explicit) return [explicit];
  return [join(cwd, ".env.local"), join(dirname(resolve(cwd)), ".env.local")];
}

// The control panel has its own kit home: sharing ~/.fabswarm-kit with an agent would share a lock and a budget.
// PCBX_KIT_HOME, or a fresh temporary directory for this run (like the autopilot: a new demo database restarts
// job ids at 1, which an old budget file would mistake for jobs that were already paid).
export function kitHomeFor(env: Record<string, string | undefined>, makeTemp: () => string): string {
  const explicit = env.PCBX_KIT_HOME?.trim();
  return explicit ? explicit : makeTemp();
}
