// deploy/npm-kit: the agent kit bundled into one file for npm. It is deliberately NOT a pnpm workspace package (a change to the kit's own package.json would change
// pnpm-lock.yaml, and the website, which depends on the kit, builds on Render with a frozen lockfile). These guard what the page and the kit rely on.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");
const pkg = JSON.parse(read("deploy/npm-kit/package.json")) as Record<string, any>;
const kit = JSON.parse(read("packages/agent-kit/package.json")) as Record<string, any>;

describe("deploy/npm-kit", () => {
  test("is publishable and has the bin the page's commands run", () => {
    expect(pkg.private).not.toBe(true);
    expect(pkg.name).toBe("@fabswarm/agent-kit");
    expect(pkg.bin).toEqual({ "fabswarm-kit": "main.js" });
    expect(pkg.files).toEqual(["main.js", "README.md"]); // nothing else ships: no source, no keys, no .env
    expect(pkg.publishConfig).toEqual({ access: "public" });
    expect(pkg.type).toBe("module");
  });

  test("the /kit page and the README tell people to run exactly this package", () => {
    expect(read("web/app/kit/page.tsx")).toContain(`npx -y ${pkg.name}`);
    expect(read("deploy/npm-kit/README.md")).toContain(`npx -y ${pkg.name}`);
  });

  test("its runtime dependencies are exactly the kit's third-party ones at the same versions (the workspace packages are bundled in, not depended on)", () => {
    const thirdParty = Object.fromEntries(Object.entries(kit.dependencies as Record<string, string>).filter(([, v]) => !v.startsWith("workspace:")));
    expect(pkg.dependencies).toEqual(thirdParty);
    expect(JSON.stringify(pkg.dependencies)).not.toMatch(/workspace:|@fabswarm\//);
  });

  test("is outside every pnpm workspace glob, so the lockfile never sees it", () => {
    const globs = [...read("pnpm-workspace.yaml").matchAll(/^\s*-\s*(\S+)\s*$/gm)].map((m) => m[1]!);
    for (const g of globs) expect("deploy/npm-kit".startsWith(g.replace(/\/\*$/, "/")) && g.endsWith("/*"), g).toBe(false);
    expect(globs).not.toContain("deploy/*");
  });

  test("the built bundle is not committed (it is 4 MB of generated code)", () => {
    expect(read("deploy/npm-kit/.gitignore")).toMatch(/^main\.js$/m);
  });

  test("build.mjs takes its externals from package.json, so the two cannot drift", () => {
    const b = read("deploy/npm-kit/build.mjs");
    expect(b).toMatch(/Object\.keys\(pkg\.dependencies/);
    expect(b).toMatch(/input: join\(root, "packages", "agent-kit", "src", "main\.ts"\)/);
  });

  test("the Tachi adapter is left out of the bundle (it pulls in Bitcoin wallet libraries), and the README says Tachi runs from the repo", () => {
    const b = read("deploy/npm-kit/build.mjs");
    expect(b).toMatch(/NOT_BUNDLED = \["@fabswarm\/adapter-tachi"\]/);
    expect(JSON.stringify(pkg.dependencies)).not.toMatch(/tachi|sats-connect/); // not a dependency either: Tachi mode is not part of the npm package
    expect(read("deploy/npm-kit/README.md")).toMatch(/PCBX_CHAIN=tachi[^\n]*(repo|repository)/);
  });

  test("check.mjs expects every tool the kit's MCP server registers, read from the server itself", () => {
    const c = read("deploy/npm-kit/check.mjs");
    expect(c).toMatch(/packages", "agent-kit", "src", "server\.ts"/);
    expect(c).not.toMatch(/!== 12\b/);
  });
});
