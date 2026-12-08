import { defineConfig, devices } from '@playwright/test';
import { databaseUrls, e2ePorts, filesDir } from './urls.ts';

const { url: databaseUrl } = databaseUrls();
// E2E_API_PORT, E2E_WEB_PORT and E2E_DATABASE give a run ports and a database of its own (urls.ts).
const ports = e2ePorts();
const webUrl = `http://localhost:${ports.web}`;
// Set E2E_BROWSER_CHANNEL=chrome to use an installed Google Chrome instead of the bundled Chromium.
const channel = process.env.E2E_BROWSER_CHANNEL ? { channel: process.env.E2E_BROWSER_CHANNEL } : {};

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  outputDir: 'test-results',
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  retries: 0,
  // One test at a time: the development route that waits for automation runs settles every app's runs, so tests running at once could do each other's work.
  workers: 1,
  use: {
    baseURL: webUrl,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], ...channel, viewport: { width: 1280, height: 800 } } },
    { name: 'phone', use: { ...devices['Desktop Chrome'], ...channel, viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true } },
    // Safari's engine at the same size, because iPhones lay out tables differently. Install it with `npx playwright install webkit`.
    { name: 'phone-webkit', use: { ...devices['iPhone 13'], viewport: { width: 360, height: 740 } } },
  ],
  webServer: [
    {
      // The database is dropped and recreated and the files directory emptied first; the API then runs its migrations on start.
      command: 'node reset-db.ts && npm run start -w server',
      cwd: import.meta.dirname,
      url: `http://localhost:${ports.api}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { SHORTLINE_DEV: '1', DATABASE_URL: databaseUrl, PORT: String(ports.api), PUBLIC_URL: webUrl, FILES_DIR: filesDir() },
    },
    {
      command: `npm run dev -w web -- --port ${ports.web} --strictPort`,
      cwd: import.meta.dirname,
      url: webUrl,
      // The web app sends /api to this run's API.
      env: { E2E_API_PORT: String(ports.api) },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
