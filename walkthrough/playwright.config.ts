import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  // One worker and default ordering run each file in order, with independent
  // browser contexts and without skipping later cases after a failed test.
  workers: 1,
  forbidOnly: !!process.env.CI,
  timeout: 45_000,
  globalTimeout: 600_000,
  globalSetup: './setup',
  reporter: process.env.CI ? [['github'], ['line']] : 'list',
  use: {
    baseURL: process.env.WALKTHROUGH_URL ?? 'http://localhost:3000',
    browserName: 'chromium',
    locale: 'en-US',
    // The midnight theme turns its animations off for this setting. Its
    // blurred, always-moving background stalled rendering on
    // CI runners, and a click then waited for a card that never settled.
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'idenplane', testMatch: 'hosted.spec.ts' },
    { name: 'midnight', testMatch: 'hosted.spec.ts' },
    { name: 'install', testMatch: ['admin.spec.ts', 'admin-pages.spec.ts', 'operations.spec.ts'] },
  ],
});
