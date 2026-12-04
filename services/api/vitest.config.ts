import { defineConfig } from "vitest/config";

// globalSetup compiles the JobBoard contract once for the chain-mode tests (test/chain*.test.ts); each of those files
// starts its own anvil.
export default defineConfig({ test: { testTimeout: 30_000, include: ["test/**/*.test.ts"], globalSetup: ["test/globalSetup.ts"] } });
