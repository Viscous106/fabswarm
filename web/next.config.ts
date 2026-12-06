import type { NextConfig } from "next";

const config: NextConfig = {
  // @fabswarm/core, @fabswarm/agent-kit, @fabswarm/adapter-evm (chain mode) and @fabswarm/adapter-ens ship TypeScript source (package.json "exports" points at src/index.ts).
  transpilePackages: ["@fabswarm/core", "@fabswarm/agent-kit", "@fabswarm/adapter-evm", "@fabswarm/adapter-ens", "@fabswarm/board-eval"],
  // The SSE proxy (app/api/events) must not be gzip-buffered by `next start`.
  compress: false,
  poweredByHeader: false,
  // Every page, the control panel included (it spends the demo wallet once unlocked): no framing by other sites (clickjacking),
  // no MIME sniffing, no full URL in the Referer to other origins, HTTPS only. No full Content-Security-Policy: Next.js relies on
  // inline scripts, and frame-ancestors is the one directive needed here.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
        ],
      },
    ];
  },
};

export default config;
