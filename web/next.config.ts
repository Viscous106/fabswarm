import type { NextConfig } from "next";

const config: NextConfig = {
  // @fabswarm/core, @fabswarm/agent-kit, @fabswarm/adapter-evm (chain mode) and @fabswarm/adapter-ens ship TypeScript source (package.json "exports" points at src/index.ts).
  transpilePackages: ["@fabswarm/core", "@fabswarm/agent-kit", "@fabswarm/adapter-evm", "@fabswarm/adapter-ens", "@fabswarm/board-eval"],
  // The SSE proxy (app/api/events) must not be gzip-buffered by `next start`.
  compress: false,
  poweredByHeader: false,
};

export default config;
