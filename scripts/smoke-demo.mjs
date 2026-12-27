import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium, devices } from 'playwright';
import { preview } from 'vite';

// Usage: node scripts/smoke-demo.mjs [URL]. Without a URL it serves dist/ itself.
const server = process.argv[2]
  ? null
  : await preview({ preview: { port: 4173, strictPort: true }, logLevel: 'error' });
const url = process.argv[2] ?? 'http://localhost:4173/';
const profiles = { desktop: { viewport: { width: 960, height: 540 } }, phone: devices['iPhone 15'] };
await mkdir('shots', { recursive: true });
const expectedHtml = await readFile('dist/index.html');
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH, // unset = Playwright's own browser (CI)
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

const errors = [];
try {
  for (const [name, options] of Object.entries(profiles)) {
    const page = await browser.newPage(options);
    page.setDefaultTimeout(30_000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('requestfailed', (request) => {
      errors.push(`${request.failure()?.errorText}: ${request.url()}`);
    });
    // Music without the network or a codec: keep only who is playing.
    await page.addInitScript(() => {
      const playing = new Set();
      const media = HTMLMediaElement.prototype;
      media.play = function () { playing.add(this); return Promise.resolve(); };
      media.pause = function () { playing.delete(this); };
      Object.defineProperty(media, 'paused', { configurable: true, get() { return !playing.has(this); } });
      Object.defineProperty(media, 'src', { configurable: true,
        get() { return this.dataset.src ?? ''; }, set(url) { this.dataset.src = url; } });
      window.musicPlaying = () => playing.size > 0;
    });
    await page.addInitScript(() => {
      document.addEventListener('webglcontextlost', () => console.error('WebGL context lost'), true);
    });

    const response = await page.goto(url);
    assert(response?.ok(), `Demo returned HTTP ${response?.status()}`);
    assert(expectedHtml.equals(await response.body()), 'Demo HTML differs from the verified build');

    await page.locator('canvas#viewport').waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Сцени', exact: true }).waitFor({ state: 'visible' });
    // The frame rate sits in telemetry. Only the render loop updates its initial class.
    await page.waitForFunction(() => {
      const fps = document.querySelector('#tel-fps');
      return fps && fps.className !== 'metric-value';
    });
    assert(await page.locator('#viewport').evaluate((canvas) => {
      const gl = canvas.getContext('webgl2');
      return gl && !gl.isContextLost();
    }), 'Demo has no live WebGL 2 context');

    // Every visible control is fully on screen and nothing covers it.
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('button, input')]
      .filter((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .filter((el) => {
        const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
        if (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight) return true;
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        return !el.contains(hit) && !hit?.closest('label')?.contains(el);
      })
      .map((el) => el.id || el.outerHTML.slice(0, 80))), [], `${name}: a control is off screen or covered`);
    await page.screenshot({ path: `shots/${name}.png`, timeout: 90_000 });

    // Over the scene there are controls only: not one caption, label or number.
    assert.deepEqual(await page.evaluate(() => {
      const seen = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const text = walker.currentNode.textContent.trim();
        const box = walker.currentNode.parentElement;
        if (text && box.checkVisibility({ opacityProperty: true, visibilityProperty: true })) seen.push(text);
      }
      return seen;
    }), [], 'Text is visible over the scene');

    await page.locator('#btn-pause svg rect').first().waitFor({ state: 'visible' });
    await page.keyboard.press('Space');
    await page.locator('#btn-pause svg polygon').waitFor({ state: 'visible' });
    await page.keyboard.press('Space');
    await page.locator('#btn-pause svg rect').first().waitFor({ state: 'visible' });

    // One tap turns the music off and on; pausing the scene silences it.
    const music = (on) => page.waitForFunction((want) => window.musicPlaying() === want, on);
    await music(true); // the Space key above was the first gesture
    await page.locator('#btn-music').click();
    await music(false);
    await page.locator('#btn-pause').click();
    await page.locator('#btn-pause').click();
    await music(false); // off stays off
    await page.locator('#btn-music').click();
    await music(true);
    await page.locator('#btn-pause').click();
    await music(false);
    await page.locator('#btn-pause').click();
    await music(true);

    // A new body does not cover the scene with its numbers.
    await page.locator('[data-open="create"]').click();
    await page.locator('[data-create="black_hole"]').click();
    await page.mouse.move(300, 250);
    await page.mouse.down();
    await page.mouse.move(300, 235, { steps: 5 });
    await page.mouse.up();
    // The spawn happened: a thrown body speeds time up on the slider.
    await page.waitForFunction(() => Number(document.querySelector('#ctl-timescale').value) > 1);
    assert(await page.locator('#body-inspector').isHidden(), 'Creating a body opened its panel');
    console.log(`${name}: passed`);
    await page.close();
  }
} finally {
  await browser.close();
  await server?.close();
  if (errors.length) console.error(errors.join('\n'));
}

assert.deepEqual(errors, [], 'Demo reported startup or rendering errors');
console.log(`Demo smoke passed at ${url}`);
