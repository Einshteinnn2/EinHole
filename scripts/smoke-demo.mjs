import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium, devices } from 'playwright';
import { preview } from 'vite';

// Usage: node scripts/smoke-demo.mjs [URL]. Without a URL it serves dist/ itself.
const server = process.argv[2]
  ? null
  : await preview({ logLevel: 'error' });
const url = process.argv[2] ?? server.resolvedUrls.local[0];
// Controls and errors do not depend on pixel density, and software WebGL pays for every pixel.
// Layout is in CSS pixels, so it stays as on the device. SMOKE_SCALE=3 gives sharp shots.
const deviceScaleFactor = Number(process.env.SMOKE_SCALE) || 0.5;
const profiles = {
  desktop: { viewport: { width: 960, height: 540 }, deviceScaleFactor },
  phone: { ...devices['iPhone 15'], deviceScaleFactor },
};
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
      window.musicSource = () => [...playing][0]?.src ?? '';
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

    // Controls are checked on the local build. A deployed URL serves the same HTML,
    // and repeating them there pushes the deploy job past its time limit.
    if (server) {
      // A still camera: pause, end the fly-in with one wheel step, wait until it settles.
      const distance = async () => parseFloat(await page.locator('#tel-distance').textContent());
      await page.locator('#btn-pause').click();
      await page.locator('#viewport').dispatchEvent('wheel', { deltaY: 1, bubbles: true, cancelable: true });
      await page.waitForFunction(() => {
        const now = parseFloat(document.querySelector('#tel-distance').textContent);
        const still = Math.abs(now - window.lastDistance) < 0.2;
        window.lastDistance = now;
        return still;
      }, null, { polling: 2000, timeout: 90_000 });

      // The sound box: opens by mouse, touch and keyboard; volume by drag or wheel.
      const box = page.locator('#sound-box');
      const volume = async () => Number(await page.locator('#ctl-volume').inputValue());
      assert(await box.isHidden(), 'The sound box is open at rest');
      if (name === 'phone') await page.locator('#btn-sound-more').tap();
      else await page.locator('#btn-music').hover();
      await box.waitFor({ state: 'visible' });
      await page.locator('#ctl-volume').evaluate((el) => el.closest('.sound-box').getAnimations().forEach((a) => a.finish()));
      const bar = await page.locator('#ctl-volume').boundingBox();
      const at = (share) => ({ x: bar.x + bar.width * share, y: bar.y + bar.height / 2 });
      if (name === 'phone') {
        const cdp = await page.context().newCDPSession(page);
        const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
        await touch('touchStart', [at(0.25)]);
        for (const share of [0.4, 0.6, 0.8]) await touch('touchMove', [at(share)]);
        await touch('touchEnd', []);
      } else {
        await page.mouse.move(at(0.25).x, at(0.25).y);
        await page.mouse.down();
        await page.mouse.move(at(0.8).x, at(0.8).y, { steps: 5 });
        await page.mouse.up();
      }
      const dragged = await volume();
      assert(dragged > 0.7, `${name}: drag left the volume at ${dragged}`);
      // Wheel notches and small trackpad steps change the volume, not the camera.
      await page.evaluate(() => {
        window.leakedWheels = 0;
        window.addEventListener('wheel', () => { window.leakedWheels++; });
      });
      const before = await distance();
      await page.locator('#ctl-volume').dispatchEvent('wheel', { deltaY: 200, bubbles: true, cancelable: true });
      for (let i = 0; i < 25; i++) await page.locator('#ctl-volume').dispatchEvent('wheel', { deltaY: 4, bubbles: true, cancelable: true });
      assert(Math.abs(await volume() - (dragged - 0.3)) < 0.02, `${name}: wheel gave ${await volume()}`);
      if (name === 'desktop') {
        await page.mouse.move(at(0.5).x, at(0.5).y);
        await page.mouse.wheel(0, -100);
        await page.waitForFunction((v) => Number(document.querySelector('#ctl-volume').value) > v, dragged - 0.3);
      }
      await page.waitForTimeout(1500);
      assert.equal(await page.evaluate(() => window.leakedWheels), 0, `${name}: a wheel over the volume reached the page`);
      // One wheel step on the scene moves it by a quarter of this distance.
      assert(Math.abs(await distance() - before) < 2, `${name}: scrolling over the volume moved the camera`);
      await page.locator('#ctl-volume').focus();
      const keyed = await volume();
      await page.keyboard.press('ArrowLeft');
      assert(await volume() < keyed, `${name}: the keyboard did not change the volume`);
      await page.locator('#ctl-track').selectOption('2');
      assert(await page.evaluate(() => window.musicSource().includes('401a9265')), `${name}: the track did not change`);
      await music(true);
      assert(await box.isVisible(), `${name}: a track chosen without a mouse closed the box`);
      await page.keyboard.press('Escape');
      await box.waitFor({ state: 'hidden' });
      if (name === 'desktop') {
        // Pointing at the speaker keeps the open panel; the box closes after a drag and leave.
        await page.locator('[data-open="settings"]').click();
        await page.locator('#btn-music').hover();
        await box.waitFor({ state: 'visible' });
        assert(await page.locator('#settings-panel').isVisible(), 'Pointing at the speaker closed the settings');
        // The open box leaves the close button of the panel free, and a mouse choice of a track closes it.
        await box.evaluate((el) => el.getAnimations().forEach((a) => a.finish()));
        await page.locator('#settings-panel [data-close-sheet]').click({ trial: true });
        await page.locator('#btn-music').hover();
        await box.waitFor({ state: 'visible' });
        await page.locator('#ctl-track').click();
        await page.locator('#ctl-track').selectOption('0');
        // The class is the state; the fade itself can take many seconds on a slow runner.
        await page.waitForFunction(() => !document.querySelector('.sound').classList.contains('open'));
        await page.mouse.move(100, 300);
        await page.locator('#btn-music').hover();
        await box.waitFor({ state: 'visible' });
        await box.evaluate((el) => el.getAnimations().forEach((a) => a.finish()));
        await page.mouse.click(at(0.5).x, at(0.5).y);
        await page.mouse.move(100, 300);
        await box.waitFor({ state: 'hidden' });
        // Closing the panel from under the open box must not bring the box back.
        const openBox = async () => {
          await page.locator('#btn-music').hover();
          await box.waitFor({ state: 'visible' });
          await box.evaluate((el) => el.getAnimations().forEach((a) => a.finish()));
        };
        await openBox();
        await page.locator('#settings-panel [data-close-sheet]').click();
        await page.waitForTimeout(700);
        assert(!await page.locator('.sound.open').count(), 'Closing the settings reopened the sound box');
        // A centred panel has its close button further left.
        await page.locator('[data-open="scenes"]').click();
        await openBox();
        await page.locator('#sheet-scenes [data-close-sheet]').click({ trial: true });
        await page.mouse.move(100, 300);
        await box.waitFor({ state: 'hidden' });
        await page.locator('[data-open="scenes"]').click();
      } else {
        // The box fits the narrowest phones.
        const size = page.viewportSize();
        await page.setViewportSize({ width: 320, height: 640 });
        const side = await box.evaluate((el) => el.getBoundingClientRect().left);
        assert(side >= 0, `The sound box starts ${side}px off the screen`);
        // Here the centred panels are full width, so their close button is under the box too.
        await page.locator('[data-open="scenes"]').click();
        await page.locator('#btn-sound-more').tap();
        await box.waitFor({ state: 'visible' });
        await box.evaluate((el) => el.getAnimations().forEach((a) => a.finish()));
        await page.locator('#sheet-scenes [data-close-sheet]').tap();
        assert(await page.locator('#sheet-scenes').isHidden(), 'The open sound box kept the panel from closing');
        await page.setViewportSize(size);
      }
      await page.locator('#btn-sound-more').focus();
      await page.keyboard.press('Enter');
      await box.waitFor({ state: 'visible' });
      await page.keyboard.press('Enter');
      await box.waitFor({ state: 'hidden' });

      await page.locator('#btn-pause').click();
    }

    // A new star keeps the hole in view: both are on screen some seconds later.
    await page.locator('[data-open="create"]').click();
    await page.locator('[data-create="star"]').click();
    const view = page.viewportSize();
    // Far to the side: a camera that followed the star would push the hole off screen.
    await page.mouse.move(view.width * 0.04, view.height * 0.6);
    await page.mouse.down();
    await page.mouse.move(view.width * 0.04, view.height * 0.52, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(6000);
    assert.equal(await page.evaluate(() => document.querySelector('canvas[data-framed]')?.dataset.framed), 'true',
      'The new star and the hole are not both on screen');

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
