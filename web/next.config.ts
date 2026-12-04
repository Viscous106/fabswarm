import type { NextConfig } from "next";

const config: NextConfig = {
  // @pcbx/core ships TypeScript source (package.json "exports" points at src/index.ts).
  transpilePackages: ["@pcbx/core"],
  // The SSE proxy (app/api/events) must not be gzip-buffered by `next start`.
  compress: false,
  poweredByHeader: false,
};

export default config;
