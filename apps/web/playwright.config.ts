import { defineConfig, devices } from '@playwright/test';

const PORT = 4323;

/**
 * The built site in three browsers, with an API made up in `e2e/api.ts`. The
 * audits of its own screens only need one browser, which is the one Ally uses.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env['CI']),
  retries: 0,
  reporter: process.env['CI'] ? 'dot' : 'list',
  use: { baseURL: `http://127.0.0.1:${String(PORT)}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testIgnore: /self-audit/ },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, testIgnore: /self-audit/ },
  ],
  webServer: {
    command: `node e2e/serve.ts ${String(PORT)}`,
    url: `http://127.0.0.1:${String(PORT)}`,
    reuseExistingServer: !process.env['CI'],
  },
});
