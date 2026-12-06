// Bundles the agent kit (packages/agent-kit/src/main.ts and the workspace packages it imports: core, adapter-evm, adapter-ens, adapter-x402) into ONE file,
// deploy/npm-kit/main.js, so the kit can be published as a single npm package: `npx -y @fabswarm/agent-kit`. The packages in this package.json's
// "dependencies" stay external (npm installs them); everything else is inlined. This folder is NOT a pnpm workspace package on purpose: changing the
// kit's own package.json would change pnpm-lock.yaml, and the website (which depends on the kit) builds on Render with a frozen lockfile.
// Needs `pnpm install` done once at the repo root (rolldown ships with vite, which the tests already use). Run:  node deploy/npm-kit/build.mjs
import { chmodSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const die = (msg) => (console.error(msg), process.exit(1));

const store = join(root, "node_modules", ".pnpm");
const dir = (() => {
  try {
    return readdirSync(store).find((d) => /^rolldown@/.test(d));
  } catch {
    return undefined;
  }
})();
if (!dir) die("rolldown was not found under node_modules/.pnpm: run `pnpm install` at the repo root first (rolldown comes with vite)");
const { build } = await import(pathToFileURL(join(store, dir, "node_modules", "rolldown", "dist", "index.mjs")).href);

const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
// Left out of the bundle and not a dependency: the kit loads the Tachi adapter only when PCBX_CHAIN=tachi, and it pulls in Bitcoin wallet libraries
// (sats-connect and others). The npm package is for the Hedera market; Tachi mode runs from the repository (docs/tachi.md).
const NOT_BUNDLED = ["@fabswarm/adapter-tachi"];
const asPattern = (name) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(/|$)`);
const external = [/^node:/, ...Object.keys(pkg.dependencies ?? {}).map(asPattern), ...NOT_BUNDLED.map(asPattern)];

await build({
  input: join(root, "packages", "agent-kit", "src", "main.ts"), // its first line is the #!/usr/bin/env node the bin needs; the bundle keeps it
  platform: "node",
  external,
  output: { file: join(here, "main.js"), format: "esm", minify: false },
});
chmodSync(join(here, "main.js"), 0o755);
console.log(`built deploy/npm-kit/main.js (${(statSync(join(here, "main.js")).size / 1e6).toFixed(1)} MB); externals: ${Object.keys(pkg.dependencies).join(", ")}`);
