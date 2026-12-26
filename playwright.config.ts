import { existsSync } from "node:fs";
import { chromium, defineConfig, devices } from "@playwright/test";

const ci = Boolean(process.env.CI);
const port = Number(process.env.PLAYWRIGHT_PORT || 3000);
// Cloud containers bring their own Chromium, often another build than the one
// this Playwright version downloads. Use it when the expected one is missing.
const containerChromium = "/opt/pw-browsers/chromium";
const executablePath = !existsSync(chromium.executablePath()) && existsSync(containerChromium)
  ? containerChromium : undefined;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./e2e",
  // The Vinext development worker can drop concurrent page-render streams.
  // Keep tests within each file sequential while still parallelizing files.
  fullyParallel: false,
  forbidOnly: ci,
  retries: ci ? 2 : 0,
  workers: ci ? 2 : 4,
  reporter: ci
    ? [["line"], ["html", { open: "never" }]]
    : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    launchOptions: { executablePath },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  expect: {
    timeout: 8_000,
  },
  projects: [
    {
      name: "desktop-chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 720 },
      },
    },
    {
      name: "mobile-chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 320, height: 800 },
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
      },
    },
  ],
  webServer: {
    command: `INGEST_TOKEN=${process.env.INGEST_TOKEN || "e2e-local-token"} pnpm exec vinext dev --hostname 127.0.0.1 --port ${port}`,
    url: baseURL,
    reuseExistingServer: !ci,
    timeout: 120_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
