import { defineConfig } from "vitest/config";

// Every test talks to a LOCAL MOCK facilitator (test/mockFacilitator.ts); test/setup.ts refuses any other network access.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], setupFiles: ["test/setup.ts"], testTimeout: 30_000 } });
