import { defineConfig } from "@playwright/test"

/**
 * End-to-end tests against a running stack.
 *   E2E_BASE_URL     app URL (default http://localhost:8080, the Docker Compose stack)
 *   CHROME_PATH      Chrome/Chromium binary (default: Playwright's "chrome" channel)
 *   E2E_DATABASE_URL optional owner connection string; when set, the journey closes the exam
 *                    window directly instead of waiting for it (see tests/support.ts)
 *   RECORD=1         record one video per role, slowed down and captioned (npm run record)
 */
const record = !!process.env.RECORD

export default defineConfig({
  testDir: "tests",
  fullyParallel: false,
  workers: 1,
  timeout: record ? 30 * 60_000 : 15 * 60_000,
  expect: { timeout: 20_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "report" }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:8080",
    actionTimeout: 20_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
})
