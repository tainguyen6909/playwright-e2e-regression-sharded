import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.BASE_URL || 'http://127.0.0.1:4175';
const useExternalServer = Boolean(process.env.BASE_URL);

export default defineConfig({
  testDir: './tests',
  workers: 2,
  fullyParallel: true,
  retries: 0,
  forbidOnly: !!process.env.CI,
  trace: 'retain-on-failure',
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    headless: true,
  },
  ...(useExternalServer
    ? {}
    : {
        webServer: {
          command: 'node app/server.mjs',
          url: 'http://127.0.0.1:4175/healthz',
          reuseExistingServer: !process.env.CI,
          timeout: 30000,
        },
      }),
  projects: [
    {
      name: 'setup',
      testMatch: /auth\.setup\.js/,
    },
    {
      name: 'chromium',
      testIgnore: /auth\.setup\.js/,
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
    },
  ],
});
