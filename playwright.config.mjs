import { defineConfig } from '@playwright/test';

// The browser checks of the built demo. They move here from scripts/smoke-demo.mjs one profile at a time.
export default defineConfig({
  testDir: 'e2e',
  timeout: 300_000, // software WebGL pays for every pixel
  forbidOnly: !!process.env.CI,
  fullyParallel: true,
  workers: 2,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:4173',
    viewport: { width: 960, height: 540 },
    deviceScaleFactor: 0.5,
    trace: 'off',
    actionTimeout: 30_000,
    navigationTimeout: 30_000,
    launchOptions: {
      executablePath: process.env.CHROMIUM_PATH, // unset = Playwright's own browser (CI)
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    },
  },
  webServer: {
    command: 'npm run preview -- --port 4173 --strictPort',
    url: 'http://localhost:4173',
    reuseExistingServer: false,
  },
});
