import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*/*.spec.ts',
  // The shared walkthrough helper must use this project's Playwright.
  tsconfig: './tsconfig.json',
  workers: 1,
  forbidOnly: !!process.env.CI,
  timeout: 210_000,
  reporter: process.env.CI ? [['github'], ['line']] : 'list',
  use: {
    browserName: 'chromium',
    locale: 'en-US',
    actionTimeout: 15_000,
    navigationTimeout: 20_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
