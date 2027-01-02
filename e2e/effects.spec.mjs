// One visible effect per invariant of AGENTS.md: the law tests check numbers, these check the picture.
import { expect, test } from '@playwright/test';
import { stubMedia } from './stub-media.mjs';

// A fixed clock and seed: each run draws the same frames on a slow and on a fast machine.
async function open(page, scene) {
  page.setDefaultTimeout(240_000);
  await page.setViewportSize({ width: 480, height: 300 });
  await page.addInitScript(stubMedia);
  await page.addInitScript(() => {
    let s = 1;
    Math.random = () => (s = (s * 48271) % 2147483647) / 2147483647;
  });
  await page.clock.install({ time: 0 });
  await page.goto('/');
  await page.clock.runFor(100);
  await page.evaluate((name) => document.querySelector(`[data-scene="${name}"]`).click(), scene);
  await page.addStyleTag({ content: '#hud-root{visibility:hidden}' });
  await set(page, 'ctl-detail', 0.5);
}

// The same events that a slider or a switch of the panel sends.
const set = (page, id, value) =>
  page.evaluate(
    ([id, value]) => {
      const input = document.getElementById(id);
      if (input.type === 'checkbox') input.checked = value;
      else input.value = value;
      for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, { bubbles: true }));
    },
    [id, value],
  );
const press = (page, selector) => page.evaluate((s) => document.querySelector(s).click(), selector);
const run = (page, frames) => page.clock.runFor(16 * frames);

// Pixels of the picture on screen, in CSS px.
async function shot(page) {
  const png = (await page.screenshot({ scale: 'css' })).toString('base64');
  const data = await page.evaluate(async (png) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(0, 0, image.width, image.height).data);
  }, png);
  return data;
}
const WIDTH = 480;
function pixels(data, test, [x0, y0, x1, y1] = [0, 0, WIDTH, 300]) {
  const found = [];
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = 4 * (y * WIDTH + x);
      if (test(data[i], data[i + 1], data[i + 2])) found.push([x, y]);
    }
  return found;
}
const warmStar = (r, g, b) => r > 220 && g > 180 && b < 235 && r > b + 20;
const redGas = (r, g, b) => r > 130 && g < 140 && r > g + 50 && r > b + 50;
// A jet is blue at low power and white at high power, the sky behind it is warm.
const jetLight = (r, g, b) => b > 110 && b >= r && (b > r + 30 || b > 200);

async function algol(page) {
  await open(page, 'algol');
  await set(page, 'ctl-timescale', 10);
  await run(page, 200);
}

test('1 gravity: weaker gravity lets the companion star fly away', async ({ page }) => {
  await algol(page);
  const before = pixels(await shot(page), warmStar).length;
  await set(page, 'ctl-g', 0.2);
  await run(page, 250);
  const after = pixels(await shot(page), warmStar).length;
  console.log('1', before, after);
  expect(before).toBeGreaterThan(100);
  expect(after).toBeLessThan(before / 5);
});

test('2 orbit: a star added by one click stays in view and moves', async ({ page }) => {
  await open(page, 'gargantua');
  await set(page, 'ctl-timescale', 2);
  await set(page, 'ctl-pcount', 2000);
  await run(page, 150);
  await press(page, '[data-create="star"]');
  await page.mouse.click(360, 150);
  const star = async () => {
    const found = pixels(await shot(page), (r, g) => r > 200 && g > 170, [320, 60, 480, 240]);
    const centre = [0, 1].map((k) => found.reduce((sum, p) => sum + p[k], 0) / found.length);
    return { size: found.length, centre };
  };
  await run(page, 150);
  const first = await star();
  await run(page, 900);
  const later = await star();
  console.log('2', JSON.stringify([first, later]));
  // A falling star goes straight at the hole: an orbiting one moves across that line.
  expect(later.size).toBeGreaterThan(20);
  expect(first.centre[1] - later.centre[1]).toBeGreaterThan(10);
});

test('3 stronger source: the gas stream from the light star to the heavy star is visible', async ({ page }) => {
  await algol(page);
  const gas = pixels(await shot(page), redGas).length;
  console.log('3', gas);
  expect(gas).toBeGreaterThan(600);
});

test('4 heating: colliding gas clouds glow white-blue', async ({ page }) => {
  await open(page, 'cloud');
  await set(page, 'ctl-timescale', 10);
  // No sky: only the gas is measured.
  await set(page, 'ctl-stars', 0);
  await set(page, 'ctl-nebula', 0);
  await run(page, 120);
  const picture = await shot(page);
  const hot = pixels(picture, (r, g, b) => b > 200 && b >= r).length;
  console.log('4', hot);
  expect(hot).toBeGreaterThan(60);
});

test('5 jets: without friction no gas falls in and the jet fades', async ({ page }) => {
  await open(page, 'gargantua');
  await set(page, 'ctl-timescale', 10);
  const jet = async (viscosity) => {
    await set(page, 'ctl-visc', viscosity);
    await run(page, 200);
    return pixels(await shot(page), jetLight, [200, 0, 280, 90]).length;
  };
  const fed = await jet(1);
  const starved = await jet(0);
  console.log('5', fed, starved);
  expect(fed).toBeGreaterThan(200);
  expect(starved).toBeLessThan(fed / 3);
});

test('6 light: the black hole hides the sky behind it and stays black', async ({ page }) => {
  await open(page, 'gargantua');
  await set(page, 'ctl-stars', 2.5);
  await set(page, 'ctl-nebula', 2.5);
  await run(page, 200);
  const picture = await shot(page);
  const shadow = pixels(picture, (r, g, b) => Math.max(r, g, b) < 12, [215, 125, 265, 165]).length;
  const sky = pixels(picture, (r, g, b) => Math.max(r, g, b) > 60).length;
  console.log('6', shadow, sky);
  expect(sky).toBeGreaterThan(20_000);
  expect(shadow).toBeGreaterThan(150);
});

test('7 lag: after a minute without frames the scene goes on at the same speed with the same settings', async ({
  page,
}) => {
  await open(page, 'algol');
  await set(page, 'ctl-timescale', 1);
  await run(page, 100);
  const settings = () =>
    page.evaluate(() => [...document.querySelectorAll('input')].map((i) => `${i.id}=${i.value}:${i.checked}`));
  // The direction from one star to the other: a zoom of the camera does not change it.
  const direction = async () => {
    const picture = await shot(page);
    const centre = (colour) => {
      const found = pixels(picture, colour);
      return [0, 1].map((k) => found.reduce((sum, p) => sum + p[k], 0) / found.length);
    };
    const [warm, blue] = [centre(warmStar), centre((r, g, b) => b > 220 && b > r + 20)];
    return Math.atan2(warm[1] - blue[1], warm[0] - blue[0]);
  };
  const turn = async () => {
    const from = await direction();
    await run(page, 30);
    const angle = (await direction()) - from;
    return (Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))) * 180) / Math.PI;
  };
  const before = await settings();
  await turn(); // the camera still settles in the first half second
  const calm = await turn();
  await page.clock.fastForward(60_000);
  const lagged = await turn();
  console.log('7', calm, lagged);
  expect(await settings()).toEqual(before);
  expect(calm).toBeGreaterThan(5);
  expect(lagged).toBeLessThan(1.4 * calm);
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('8 simplification: a weak device still shows the gas stream', async ({ page }) => {
    await algol(page);
    const gas = pixels(await shot(page), redGas).length;
    console.log('8', gas);
    expect(gas).toBeGreaterThan(600);
  });
});
