import { defineConfig } from '@playwright/test';
import { appOrigin } from './src/registration';

export default defineConfig({
  testDir: './tests',
  globalSetup: './tests/setup.ts',
  forbidOnly: true,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: appOrigin,
    browserName: 'chromium',
    locale: 'en-US',
  },
});
