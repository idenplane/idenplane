import { defineConfig } from '@playwright/test';

export default defineConfig({
  globalSetup: './setup.js',
  workers: 1,
  forbidOnly: true,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: new URL(process.env.NEXT_PUBLIC_IDENPLANE_REDIRECT_URI).origin,
    browserName: 'chromium',
    locale: 'en-US',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    screenshot: 'only-on-failure',
  },
});
