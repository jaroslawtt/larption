import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

// `pnpm e2e:mobile` (epic mobile-layout, ticket 01): every screen on a phone,
// at 390×844 and at 320×640 (two Chromium projects with `isMobile` and
// `hasTouch`): no sideways scroll, the main controls inside the window and a
// screenshot in results/. Every ticket of the epic adds its screens.
// Servers are started here on ports of their own (3120, 3121 and 3123 unless
// E2E_*_PORT says otherwise), never the owner's dev server on 3000. The
// backend runs on driftless_test. The frontend is a production build
// (`next build`, then `next start`): its service worker precaches everything
// the offline shell needs, which `next dev` does not (it loads chunks the
// shell never names and reloads in a loop offline), and its first frame is
// the one users get. A production build takes only a wss: COLLABORATION_URL,
// so `tls-relay.ts` puts a certificate made for the run in front of the
// backend's websocket. Not part of `pnpm test`, the gate or CI.
const ROOT = join(import.meta.dirname, "../..");
const BACKEND = join(ROOT, "backend");
const FRONTEND = join(ROOT, "frontend");
const FRONTEND_PORT = Number(process.env["E2E_FRONTEND_PORT"] ?? 3120);
const BACKEND_PORT = Number(process.env["E2E_BACKEND_PORT"] ?? 3121);
const FRONTEND_ORIGIN = `http://127.0.0.1:${String(FRONTEND_PORT)}`;
const BACKEND_ORIGIN = `http://127.0.0.1:${String(BACKEND_PORT)}`;
const TLS_PORT = Number(process.env["E2E_TLS_PORT"] ?? 3123);

const envFile = join(BACKEND, ".env");

if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const testDatabaseUrl = process.env["TEST_DATABASE_URL"];

if (!testDatabaseUrl?.endsWith("_test")) {
  throw new Error(
    "TEST_DATABASE_URL must be set in backend/.env and name a database ending in _test.",
  );
}

// One tag per run, shared with the workers through the environment (they
// load this file again): the throwaway users' emails carry it, and the
// teardown deletes only those. The migration runs once, before the servers.
const isMainProcess = process.env["E2E_RUN_TAG"] === undefined;

process.env["E2E_RUN_TAG"] ??= crypto.randomUUID().slice(0, 8);
process.env["E2E_BACKEND_ORIGIN"] = BACKEND_ORIGIN;
process.env["E2E_FRONTEND_ORIGIN"] = FRONTEND_ORIGIN;

if (isMainProcess) {
  execFileSync(
    "bun",
    ["run", "src/scripts/e2e-mobile-database.ts", "migrate"],
    {
      cwd: BACKEND,
      env: { ...process.env, DATABASE_URL: testDatabaseUrl },
      stdio: "inherit",
    },
  );
}

export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  outputDir: "results/artifacts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 600_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  globalTeardown: "./global-teardown.ts",
  use: {
    baseURL: FRONTEND_ORIGIN,
    trace: "retain-on-failure",
    // A tap that can never land fails in seconds, not at the test timeout.
    actionTimeout: 15_000,
    // The offline screens' contexts, when a ticket adds them, let the worker
    // in themselves.
    serviceWorkers: "block",
  },
  projects: [
    {
      name: "phone-390",
      use: {
        browserName: "chromium",
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: "phone-320",
      use: {
        browserName: "chromium",
        viewport: { width: 320, height: 640 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: [
    {
      command: "bun run src/scripts/e2e-backend.ts",
      cwd: BACKEND,
      env: {
        DATABASE_URL: testDatabaseUrl,
        FRONTEND_ORIGIN,
        PORT: String(BACKEND_PORT),
      },
      url: `${BACKEND_ORIGIN}/auth/me`,
      // A 401 is an answer: the server is up.
      gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
      reuseExistingServer: false,
      // Includes the wait for the cleaners' advisory locks (e2e-backend.ts).
      timeout: 150_000,
    },
    {
      command: `bun run e2e/dark-theme/tls-relay.ts ${String(TLS_PORT)} ${String(BACKEND_PORT)}`,
      cwd: ROOT,
      url: `https://127.0.0.1:${String(TLS_PORT)}/auth/me`,
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `pnpm run build && pnpm exec next start -p ${String(FRONTEND_PORT)} -H 127.0.0.1`,
      cwd: FRONTEND,
      env: {
        API_BASE_URL: BACKEND_ORIGIN,
        COLLABORATION_URL: `wss://127.0.0.1:${String(TLS_PORT)}`,
      },
      url: `${FRONTEND_ORIGIN}/sign-in`,
      reuseExistingServer: false,
      timeout: 600_000,
    },
  ],
});
