import { defineConfig, devices } from '@playwright/test';

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';
const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:8000';
const CI = !!process.env.CI;

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  workers: 1,
  reporter: [
    ['html', { outputFolder: 'playwright-report' }],
    ['list'],
    ['json', { outputFile: 'test-results.json' }],
  ],
  outputDir: 'test-results',
  timeout: 180_000,
  expect: { timeout: 15_000 },

  use: {
    baseURL: FRONTEND_URL,
    extraHTTPHeaders: {
      'X-E2E-Test': 'true',
    },
    trace: CI ? 'on-first-retry' : 'off',
    screenshot: 'only-on-failure',
    video: CI ? 'on-first-retry' : 'off',
  },

  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
          ],
        },
      },
    },
  ],

  webServer: CI
    ? []
    : [
        {
          command: 'cd ../systemcraftUI-v3 && npm run dev',
          url: FRONTEND_URL,
          reuseExistingServer: true,
          timeout: 60_000,
          cwd: '../systemcraftUI-v3',
        },
      ],
});
