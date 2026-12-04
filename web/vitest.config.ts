import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { testTimeout: 30_000,
    include: ["test/**/*.test.ts"],
    coverage: { provider: "v8", include: ["lib/**/*.ts"], exclude: ["lib/server.ts"], reporter: [["text", { skipFull: false }]] },
  },
});
