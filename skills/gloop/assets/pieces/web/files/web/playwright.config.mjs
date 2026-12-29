import { defineConfig, devices } from "@playwright/test";

// Run through `bash web/scripts/e2e-gate.sh`: it builds for production, serves that build and sets BASE_URL.
// There is no webServer block on purpose: tests never start, or attach to, a dev server.
if (!process.env.BASE_URL) throw new Error("BASE_URL is not set. Run: bash web/scripts/e2e-gate.sh");

export default defineConfig({
  testDir: "e2e",
  forbidOnly: true,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: process.env.BASE_URL, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
