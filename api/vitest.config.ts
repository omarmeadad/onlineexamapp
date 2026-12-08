import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    environment: "node",
    fileParallelism: false,
    globalSetup: ["test/global-setup.ts"],
    env: {
      NODE_ENV: "test",
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgresql://exam:exam@localhost:5432/exam_test",
      APP_DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgresql://exam:exam@localhost:5432/exam_test",
    },
    coverage: { include: ["src/modules/**", "src/lib/**", "src/middleware/**"] },
  },
})
