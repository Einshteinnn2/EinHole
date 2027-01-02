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
