import { defineConfig } from "vitest/config";

// globalSetup compiles the contract once (forge build); each test file starts its own anvil (src/testing.ts) so
// files can run in parallel without sharing a chain clock or nonces.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], globalSetup: ["test/globalSetup.ts"], testTimeout: 30_000, hookTimeout: 60_000 } });
