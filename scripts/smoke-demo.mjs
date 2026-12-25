import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const url = process.argv[2];
assert(url, 'Usage: node scripts/smoke-demo.mjs <demo URL>');
const expectedHtml = await readFile('dist/index.html');
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH, // unset = Playwright's own browser (CI)
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.setDefaultTimeout(30_000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('requestfailed', (request) => {
    errors.push(`${request.failure()?.errorText}: ${request.url()}`);
  });
  await page.addInitScript(() => {
    document.addEventListener('webglcontextlost', () => console.error('WebGL context lost'), true);
  });

  const response = await page.goto(url);
  assert(response?.ok(), `Demo returned HTTP ${response?.status()}`);
  assert(expectedHtml.equals(await response.body()), 'Demo HTML differs from the verified build');

  await page.locator('canvas#viewport').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Gargantua Lab', exact: true }).waitFor({ state: 'visible' });
  // Startup inserts the FPS label. Only the render loop updates its initial class.
  await page.waitForFunction(() => {
    const fps = document.querySelector('#tel-fps');
    return fps && fps.className !== 'metric-value';
  });
  assert(await page.locator('#viewport').evaluate((canvas) => {
    const gl = canvas.getContext('webgl2');
    return gl && !gl.isContextLost();
  }), 'Demo has no live WebGL 2 context');

  await page.locator('#btn-pause svg rect').first().waitFor({ state: 'visible' });
  await page.keyboard.press('Space');
  await page.locator('#btn-pause svg polygon').waitFor({ state: 'visible' });
  await page.keyboard.press('Space');
  await page.locator('#btn-pause svg rect').first().waitFor({ state: 'visible' });
} finally {
  await browser.close();
  if (errors.length) console.error(errors.join('\n'));
}

assert.deepEqual(errors, [], 'Demo reported startup or rendering errors');
console.log(`Demo smoke passed at ${url}`);
