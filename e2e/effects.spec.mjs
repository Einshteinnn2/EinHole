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
  await page.clock.pauseAt(60_000); // no frame runs by itself: only run() and the lag test move time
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
// The same time with a third of the pictures drawn: only for a slow scene, where the step limit does not bind.
async function skim(page, frames) {
  for (let i = 0; i < frames; i += 3) await page.clock.fastForward(48);
}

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
const blueStar = (r, g, b) => b > 220 && b > r + 20;
const centre = (found) => [0, 1].map((k) => found.reduce((sum, p) => sum + p[k], 0) / found.length);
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
  const picture = await shot(page);
  const after = pixels(picture, warmStar).length;
  console.log('1', before, after);
  expect(before).toBeGreaterThan(100);
  expect(after).toBeLessThan(before / 5);
  expect(pixels(picture, blueStar).length).toBeGreaterThan(100); // the picture is still there
});

test('2 orbit: a star added by one click stays in view and moves', async ({ page }) => {
  await open(page, 'gargantua');
  await set(page, 'ctl-timescale', 2);
  await set(page, 'ctl-pcount', 2000);
  await skim(page, 150);
  const star = async () => {
    const found = pixels(await shot(page), (r, g) => r > 200 && g > 170, [320, 60, 480, 240]);
    return { size: found.length, centre: centre(found) };
  };
  const empty = (await star()).size; // what is there before the click is not the new star
  await press(page, '[data-create="star"]');
  await page.mouse.click(360, 150);
  await skim(page, 150);
  const first = await star();
  await skim(page, 900);
  const later = await star();
  console.log('2', empty, JSON.stringify([first, later]));
  // A falling star goes straight at the hole: an orbiting one moves across that line.
  expect(empty).toBeLessThan(10);
  expect(later.size).toBeGreaterThan(40);
  expect(first.centre[1] - later.centre[1]).toBeGreaterThan(10);
});

test('3 stronger source: gas of the light star reaches the heavy star', async ({ page }) => {
  await algol(page);
  const picture = await shot(page);
  // Algol: the orange star (0.7 suns) fills its lobe, the blue one (3.17 suns) takes the gas.
  const light = centre(pixels(picture, warmStar));
  const heavy = centre(pixels(picture, blueStar));
  const gas = pixels(picture, redGas);
  const apart = Math.hypot(heavy[0] - light[0], heavy[1] - light[1]);
  const between = gas.filter(
    ([x, y]) => Math.hypot(x - light[0], y - light[1]) + Math.hypot(x - heavy[0], y - heavy[1]) < 1.15 * apart,
  );
  const arrived = gas.filter(([x, y]) => Math.hypot(x - heavy[0], y - heavy[1]) < 0.4 * apart);
  console.log('3', gas.length, between.length, arrived.length);
  expect(between.length).toBeGreaterThan(500);
  expect(arrived.length).toBeGreaterThan(40);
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
    await run(page, 120);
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
  expect(shadow).toBeGreaterThan(300);
});

test('7 lag: a minute without frames keeps the speed and the settings', async ({ page }) => {
  await open(page, 'algol');
  await set(page, 'ctl-timescale', 1);
  await run(page, 300); // the fly-in ends
  await press(page, '[data-cam="static"]'); // only the scene moves now
  await run(page, 30);
  const settings = () =>
    page.evaluate(() => [...document.querySelectorAll('input')].map((i) => `${i.id}=${i.value}:${i.checked}`));
  // The direction from one star to the other: a zoom of the camera does not change it.
  const direction = async () => {
    const picture = await shot(page);
    const [warm, blue] = [centre(pixels(picture, warmStar)), centre(pixels(picture, blueStar))];
    return Math.atan2(warm[1] - blue[1], warm[0] - blue[0]);
  };
  const turn = async (during) => {
    const from = await direction();
    await during();
    await run(page, 30);
    const angle = (await direction()) - from;
    return (Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))) * 180) / Math.PI;
  };
  const before = await settings();
  const calm = await turn(async () => {});
  const lagged = await turn(() => page.clock.fastForward(60_000));
  console.log('7', calm, lagged);
  expect(await settings()).toEqual(before);
  expect(calm).toBeGreaterThan(5);
  expect(lagged).toBeGreaterThan(0.7 * calm);
  expect(lagged).toBeLessThan(1.5 * calm);
});

test.describe('on a sharp screen', () => {
  test.use({ deviceScaleFactor: 2 });
  test('8 simplification: half the detail keeps the gas and both stars', async ({ page }) => {
    await algol(page);
    await press(page, '#btn-pause');
    await press(page, '[data-cam="static"]'); // the two pictures differ by detail only
    await run(page, 10);
    const drawn = [];
    const draw = async (detail) => {
      await set(page, 'ctl-detail', detail);
      await run(page, 2);
      drawn.push(await page.evaluate(() => document.getElementById('viewport').width));
      return shot(page);
    };
    const full = await draw(1);
    const half = await draw(0.5);
    expect(drawn[1]).toBeLessThan(drawn[0]); // the simplification was applied
    const seen = (picture) => [redGas, warmStar, blueStar].map((colour) => pixels(picture, colour).length);
    const [before, after] = [seen(full), seen(half)];
    console.log('8', before.join(' '), '/', after.join(' '));
    // Nothing is lost. Known gap: the thin gas stream is drawn about twice as wide at half detail.
    for (const [k, count] of before.entries()) {
      expect(count).toBeGreaterThan(150);
      expect(after[k]).toBeGreaterThan(0.8 * count);
    }
    for (const star of [1, 2]) expect(after[star]).toBeLessThan(1.25 * before[star]);
  });
});
