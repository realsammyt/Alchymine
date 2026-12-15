const { defineConfig } = require("@playwright/test");

// Keep credentials, production URLs and live delivery out of these checks.
const host = "127.0.0.1";
const port = 43512;
const baseURL = `http://${host}:${port}`;

module.exports = defineConfig({
  testDir: ".",
  testMatch: "*.spec.cjs",
  reporter: "line",
  workers: 1,
  retries: 0,
  timeout: 60_000,
  use: {
    baseURL,
    browserName: "chromium",
    viewport: { width: 320, height: 800 },
    reducedMotion: "reduce",
    serviceWorkers: "block",
  },
  webServer: {
    command: "node standalone.cjs",
    env: { PORT: String(port), HOSTNAME: host },
    url: baseURL + "/api/health",
    reuseExistingServer: false,
    timeout: 45_000,
  },
});
