// A new scene takes nothing from the one before it, also with long frames.
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Page } from 'playwright';

let server: Awaited<ReturnType<typeof createServer>>;
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let page: Page;

const click = (selector: string) => page.evaluate((s) => document.querySelector<HTMLElement>(s)!.click(), selector);
const shown = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('canvas#gas')].some((c) => c.style.display === 'block'));
const gasMass = () => page.evaluate(() => {
  const p = (window as unknown as { engine: { particles: { count: number; flags: Uint8Array; mass: Float32Array } } }).engine.particles;
  let total = 0;
  for (let i = 0; i < p.count; i++) if (p.flags[i] & 1) total += p.mass[i];
  return total;
});

beforeAll(async () => {
  server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    // The same flags as the gas pass of check-pixels.mjs: WebGL and WebGPU on one software adapter.
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu',
      '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'],
  });
  page = await browser.newPage({ viewport: { width: 320, height: 200 } });
  await page.goto(server.resolvedUrls!.local[0]);
  // A string: Vitest rewrites import() in a function, and the page cannot run that.
  await page.evaluate(`import('/src/physics/engine.ts').then(({ PhysicsEngine }) => {
    const update = PhysicsEngine.prototype.update;
    PhysicsEngine.prototype.update = function (dt) { window.engine = this; return update.call(this, dt); };
  })`);
  await page.waitForFunction(() => 'engine' in window);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

test('the gas of two holes does not stay over the paused cloud', async () => {
  await page.evaluate(() => {
    const slider = document.querySelector<HTMLInputElement>('#ctl-pcount')!;
    slider.value = '2000';
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('#btn-pause');
  await click('[data-scene="binary"]');
  await expect.poll(shown, { timeout: 60_000 }).toBe(true);
  await click('[data-scene="cloud"]');
  await expect.poll(shown, { timeout: 15_000 }).toBe(false);
}, 120_000);

test('default settings do not change the gas mass of the cloud', async () => {
  await click('[data-scene="cloud"]');
  const fresh = await gasMass();
  await click('[data-scene="gargantua"]');
  await page.evaluate(() => {
    const slider = document.querySelector<HTMLInputElement>('#ctl-density')!;
    slider.value = '2';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('[data-scene="cloud"]');
  await click('#btn-defaults');
  expect(await gasMass()).toBeCloseTo(fresh, 3);
}, 120_000);

test('default settings take back the density moved in the cloud', async () => {
  await click('[data-scene="cloud"]');
  const fresh = await gasMass();
  await page.evaluate(() => {
    const slider = document.querySelector<HTMLInputElement>('#ctl-density')!;
    slider.value = '2';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('#btn-defaults');
  expect(await gasMass()).toBeCloseTo(fresh, 3);
}, 120_000);
