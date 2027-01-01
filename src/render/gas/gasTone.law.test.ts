/**
 * Twice the gas light must reach the eye as twice the light. A screen decodes the
 * canvas values with the sRGB curve, so the card gas must encode with it. The
 * roll-off 1 - exp(-2c) is the renderer's own exposure; the test undoes it.
 * Source: https://www.w3.org/TR/css-color-4/#color-conversion-code (IEC 61966-2-1)
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Page } from 'playwright';

let server: Awaited<ReturnType<typeof createServer>>;
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let page: Page;

beforeAll(async () => {
  server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
      '--use-webgpu-adapter=swiftshader'],
  });
  page = await browser.newPage();
  await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
  await page.waitForFunction(() => 'width' in window);
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

const light = async (brightness: number) => {
  const { top, linear } = await page.evaluate(
    (b) => (window as unknown as { shown(b: number): Promise<{ top: number; linear: number }> }).shown(b),
    brightness,
  );
  return { top, gas: -Math.log(1 - linear) / 2 };
};

test('the light of thin gas on the screen is proportional to the light of the gas', async () => {
  const faint = await light(1 / 20000);
  const bright = await light(8 / 20000);
  // Both are in the readable part of the 8-bit range.
  expect(faint.top).toBeGreaterThan(8);
  expect(bright.top).toBeLessThan(250);
  expect(bright.gas / faint.gas).toBeGreaterThan(7.4);
  expect(bright.gas / faint.gas).toBeLessThan(8.6);
}, 60_000);

type Sum = { inside: number; outside: number; insideClear: number; outsideClear: number };
const shadow = (parcelZ: number) =>
  page.evaluate((z) => (window as unknown as { shadow(z: number): Promise<Sum> }).shadow(z), parcelZ);

// No light crosses a horizon: gas behind it lights nothing inside the shadow, gas in front does.
// Source: https://arxiv.org/abs/astro-ph/9912263 (Falcke, Melia & Agol 2000, the black hole shadow)
test('gas behind a hole does not light its shadow, however wide its point is', async () => {
  const behind = await shadow(-3);
  const front = await shadow(3);
  expect(behind.insideClear).toBeGreaterThan(1);
  expect(behind.inside).toBe(0);
  // Beside the shadow the same gas gives the same light as without the hole.
  expect(behind.outside).toBe(behind.outsideClear);
  expect(front.inside).toBe(front.insideClear);
  expect(front.inside).toBeGreaterThan(1);
}, 60_000);
