import { defineConfig } from '@playwright/test';
import { appOrigin } from './tests/setup';

export default defineConfig({
  testDir: './tests',
  globalSetup: './tests/setup.ts',
  workers: 1,
  forbidOnly: true,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL: appOrigin,
    browserName: 'chromium',
    locale: 'en-US',
  },
});
