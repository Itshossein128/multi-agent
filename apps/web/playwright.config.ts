import { defineConfig, devices } from "@playwright/test";

const externalBaseUrl = process.env.E2E_BASE_URL;
const e2ePort = process.env.E2E_PORT ?? "3060";
const executablePath = process.env.E2E_BROWSER_PATH;
const e2eExecutionPort = process.env.E2E_EXECUTION_PORT ?? "4100";
const e2eBaseUrl = externalBaseUrl ?? `http://127.0.0.1:${e2ePort}`;
const e2eExecutionUrl = `http://127.0.0.1:${e2eExecutionPort}`;

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: e2eBaseUrl,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: executablePath ? "off" : "retain-on-failure",
  },
  projects: [{ name: "chrome", use: { ...devices["Desktop Chrome"], ...(executablePath ? { launchOptions: { executablePath } } : { channel: "chrome" }) } }],
  webServer: externalBaseUrl ? [] : [
    {
      command: "pnpm --dir ../.. --filter server dev",
      env: {
        PORT: e2eExecutionPort,
        WEB_ORIGIN: e2eBaseUrl,
        LOCAL_MODEL_ALLOWED_ORIGINS: `http://127.0.0.1:${process.env.E2E_MODEL_PORT ?? "11435"}`,
      },
      url: `${e2eExecutionUrl}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `pnpm exec next ${process.env.E2E_USE_BUILD === "1" ? "start" : "dev"} -p ${e2ePort} -H 127.0.0.1`,
      env: { EXECUTION_SERVER_URL: e2eExecutionUrl },
      url: `${e2eBaseUrl}/login`,
      // An existing dev server may point at a different database. Reuse is
      // explicit via E2E_BASE_URL so test writes stay in the selected stack.
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
