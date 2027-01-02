/**
 * @law A disk is a continuous fluid, and its parcels are only samples of it: the drawn gas does not
 *      turn into separate grains because the user adds a second hole.
 * Source: https://doi.org/10.1088/0034-4885/68/8/R01 (Monaghan 2005: particles of smoothed particle
 *      hydrodynamics are interpolation points of a continuum, and a field is their kernel sum).
 *      The card draws that sum; the CPU parcels draw as points until the card takes over.
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { expect, test } from 'vitest';

test('the card draws the gas from the first frame after a second hole is added', async () => {
  const server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
    await page.waitForFunction(() => 'secondHole' in window);
    const out = await page.evaluate(() => (window as unknown as { secondHole: () => Promise<{ alone: boolean; first: boolean }> }).secondHole());
    // A lone hole keeps its painted disk; the card takes over with the second one.
    expect(out).toEqual({ alone: false, first: true });
  } finally {
    await browser.close();
    await server.close();
  }
}, 240_000);
