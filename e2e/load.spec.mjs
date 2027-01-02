import { expect, test } from '@playwright/test';
import { stubMedia } from './stub-media.mjs';

test('every load shows another scene and starts another song than the load before', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(stubMedia);
  // Always the same chance: only the memory of the last load can change the next one.
  await page.addInitScript(() => { Math.random = () => 0; });

  const source = () => page.evaluate(() => window.musicSource());
  let last = {};
  for (let load = 0; load < 6; load++) {
    await page.goto('/');
    await page.getByRole('button', { name: 'Сцени', exact: true }).waitFor();
    await page.keyboard.press('Shift'); // a first gesture starts the music
    await expect.poll(source, { timeout: 30_000 }).not.toBe('');
    const now = {
      scene: await page.locator('[data-scene][aria-pressed="true"]').getAttribute('data-scene'),
      song: await source(),
    };
    if (!load) expect(now.song, 'The songs are not shuffled').not.toContain('5fb00a40');
    expect(now.scene, `load ${load}: the same scene again`).not.toBe(last.scene);
    expect(now.song, `load ${load}: the same song again`).not.toBe(last.song);
    last = now;
  }
  expect(errors).toEqual([]);
});

test('a drag of the time slider keeps it under the pointer while the scene runs slow', async ({ page }) => {
  await page.addInitScript(stubMedia);
  await page.goto('/');
  await page.getByRole('button', { name: 'Сцени', exact: true }).waitFor();
  await page.locator('[data-scene="gargantua"]').evaluate((button) => button.click());
  await page.keyboard.press('Escape');
  // A slow machine: the scene cannot run at the speed that the slider asks for.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const slider = page.locator('#ctl-timescale');
  await slider.evaluate((input) => { input.value = '5'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await expect(page.locator('#val-timescale')).toContainText('із', { timeout: 60_000 });

  const track = await slider.boundingBox();
  const y = track.y + track.height / 2;
  await page.mouse.move(track.x + track.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width - 1, y, { steps: 5 });
  const widths = new Set();
  for (let sample = 0; sample < 20; sample++) {
    widths.add(Math.round((await slider.boundingBox()).width));
    await page.waitForTimeout(250);
  }
  await page.mouse.up();
  expect([...widths], 'The track changed its length under the pointer').toHaveLength(1);
  await expect(slider).toHaveValue('10');
});
