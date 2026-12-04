import { defineConfig } from "vitest/config";

// test/live.test.ts reads live Sepolia and runs only with PCBX_ENS_LIVE=1 (`pnpm test:live`).
export default defineConfig({ test: { include: ["test/**/*.test.ts"], testTimeout: 60_000 } });
