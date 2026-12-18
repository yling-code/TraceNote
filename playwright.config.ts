import { defineConfig } from '@playwright/test';
import { resolveBrowserLaunchOptions } from './e2e/helpers/browser';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: resolveBrowserLaunchOptions(),
  },
  projects: [
    {
      name: 'local-mode',
      testMatch: /.*\.local\.spec\.ts/,
    },
    {
      name: 'readonly-demo',
      testMatch: /.*\.readonly\.spec\.ts/,
    },
  ],
});
