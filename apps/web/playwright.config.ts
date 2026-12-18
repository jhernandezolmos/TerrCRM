import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests for the web app (D41), against the real api and Postgres (`TERR_TEST_DATABASE_URL`).
 * CI uses Playwright's Chromium; locally `PW_CHANNEL=chrome pnpm e2e` uses the installed Chrome with a throwaway
 * profile, so nothing needs downloading.
 */
const port = Number(process.env.TERR_E2E_PORT ?? 4317);
const baseURL = `http://localhost:${port}`;
const browser = process.env.PW_BROWSER;
const channel = browser ? undefined : process.env.PW_CHANNEL;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    ...(channel ? { channel } : {}),
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    browser === "firefox" ? { name:"firefox",use:{...devices["Desktop Firefox"]},dependencies:["setup"] } :
    browser === "webkit" ? { name:"webkit",use:{...devices["Desktop Safari"]},dependencies:["setup"] } :
    { name: "chromium", use: { ...devices["Desktop Chrome"], ...(channel ? { channel } : {}) }, dependencies: ["setup"] },
  ],
  webServer: {
    // Build the app, then start the api that serves it (fresh database each run).
    command: "pnpm build && pnpm --filter @terr/api e2e:server",
    url: `${baseURL}/healthz`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "pipe",
    // Lets the server drop its test database on the way out.
    gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
  },
});
