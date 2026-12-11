import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    testTimeout: 90_000,
    hookTimeout: 90_000,
    // Each file gets its own module graph (and so its own in-memory database).
    isolate: true,
    fileParallelism: false,
    env: { CRM_PROVIDER: "scripted", CRM_SEED: "1" },
  },
});
