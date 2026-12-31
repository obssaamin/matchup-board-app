// End-to-end tests: the real app, served by dev-server.mjs, over a seeded Postgres with ESPN mocked server-side.
//   DATABASE_URL_TEST=postgresql://... npx playwright test
// PW_CHANNEL=chrome uses an installed Google Chrome instead of Playwright's Chromium download.
import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT || 4173);
const channel = process.env.PW_CHANNEL || undefined;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,          // one shared seeded database
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  timeout: 20_000,
  use: {
    baseURL: process.env.E2E_BASE_URL || `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    timezoneId: 'America/Chicago',
    locale: 'en-US',
  },
  projects: [
    { name: 'phone', use: { ...devices['Pixel 7'], channel } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel }, testMatch: /smoke\.spec/ },
  ],
  webServer: process.env.E2E_BASE_URL ? undefined : {
    command: 'node tests/helpers/server.mjs',
    url: `http://127.0.0.1:${PORT}/styles.css`,
    reuseExistingServer: false,
    env: { PORT: String(PORT), SEED: '1', DATABASE_URL: process.env.DATABASE_URL_TEST || '', DATABASE_URL_TEST: process.env.DATABASE_URL_TEST || '' },
  },
});
