import { defineConfig } from "vitest/config";

// Unit tests run offline. Tests marked live talk to the real Tachi signet daemon (read-only, no funds) and run only with
// PCBX_TACHI_LIVE=1.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], testTimeout: 60_000 } });
