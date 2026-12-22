import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  timeout: 30_000,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:4212',
    channel: process.env.CI ? undefined : 'chrome',
    viewport: { width: 1360, height: 900 },
  },
  webServer: {
    command: 'npx vite build && npx vite preview --port 4212 --strictPort',
    url: 'http://localhost:4212',
    reuseExistingServer: false,
  },
});
