import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // the tests check results, not speed: a busy Mac or a slow build machine may take several times longer
    testTimeout: 30000,
  },
});
