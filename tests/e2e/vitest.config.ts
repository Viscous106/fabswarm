import { defineConfig } from "vitest/config";

// The cycle runs real containers one after another: give it minutes, not seconds.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], testTimeout: 900_000, hookTimeout: 120_000, fileParallelism: false } });
