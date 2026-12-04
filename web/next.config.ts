import type { NextConfig } from "next";

const config: NextConfig = {
  // @pcbx/core and @pcbx/agent-kit ship TypeScript source (package.json "exports" points at src/index.ts).
  transpilePackages: ["@pcbx/core", "@pcbx/agent-kit"],
  // The SSE proxy (app/api/events) must not be gzip-buffered by `next start`.
  compress: false,
  poweredByHeader: false,
};

export default config;
