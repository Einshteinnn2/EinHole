/**
 * One parcel stands for the gas around it, out to its smoothing length:
 * h = eta (m / rho)^(1/nu), and the cubic spline kernel ends at 2h. The drawn
 * gas is a thin disk seen as a surface: nu = 2 (our choice). So gas that is 16
 * times thinner is drawn with points 4 times wider, and no gaps open in it.
 * Source: https://arxiv.org/abs/0709.0832 (Price 2007, SPLASH)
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

const splat = (count: number) =>
  page.evaluate(
    (n) => (window as unknown as { width(n: number): Promise<{ lit: number; light: number }> }).width(n),
    count,
  );

test('thinner gas is drawn with wider points, as the smoothing length says', async () => {
  // 4 and 64 parcels on one grid node: densities 16 times apart, in a paused scene.
  const thin = await splat(4);
  const dense = await splat(64);
  expect(thin.lit / dense.lit).toBeGreaterThan(3.5);
  expect(thin.lit / dense.lit).toBeLessThan(4.5);
  // 2h = 2.4 / sqrt(64) = 0.3 units; 0.032 of half the screen to a unit, 1024 px to half the screen.
  expect(Math.abs(dense.lit - 2 * 0.3 * 0.032 * 1024)).toBeLessThan(2.5);
  // The same gas mass gives the same light, however wide its points are.
  expect(thin.light / dense.light).toBeGreaterThan(0.85);
  expect(thin.light / dense.light).toBeLessThan(1.15);
}, 60_000);
