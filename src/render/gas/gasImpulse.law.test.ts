/**
 * @law An impulse changes the velocity of the gas it reaches, wherever that gas is held: the
 *      drawn WebGPU gas of several holes must take the user's push as the engine's gas does.
 * Source: https://doi.org/10.1088/0034-4885/68/8/R01 (Monaghan 2005: gas parcels carry their own
 *      velocity, and an outside force per mass changes it; an impulse is that force times a short
 *      time). The squared falloff over the radius and the directions are the tool's own design
 *      (engine.applyImpulse), which is the reference here.
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { expect, test } from 'vitest';

interface Push { error?: string; near: number; mean: number; worst: number; far: number }

test('a click with the impulse tool pushes the drawn gas of two holes', async () => {
  const server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
    await page.waitForFunction(() => 'impulse' in window);
    for (const mode of ['swirl', 'attract', 'repel', 'directional']) {
      const out = await page.evaluate((mode) => (window as unknown as {
        impulse: (m: string) => Promise<Push>;
      }).impulse(mode), mode);
      expect(out.error).toBeUndefined();
      expect(out.near).toBeGreaterThan(100);
      expect(out.mean).toBeGreaterThan(0.1);
      expect(out.worst).toBeLessThan(1e-3);
      expect(out.far).toBeLessThan(1e-6);
    }
  } finally {
    await browser.close();
    await server.close();
  }
}, 240_000);
