import { defineConfig, devices } from '@playwright/test';

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';
const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:8000';

export default defineConfig({
  testDir: './tests',
  testMatch: ['**/smoke-*.spec.js', '**/url-shortener.spec.js', '**/stream-proc.spec.js'],
  fullyParallel: false,
  forbidOnly: true,
  retries: 1,
  workers: 1,
  reporter: [['list'], ['junit', { outputFile: 'smoke-junit.xml' }]],
  timeout: 240_000,

  use: {
    baseURL: FRONTEND_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
        },
      },
    },
  ],

  webServer: {
    command: 'cd ../systemcraftUI-v3 && npm run dev',
    url: FRONTEND_URL,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
