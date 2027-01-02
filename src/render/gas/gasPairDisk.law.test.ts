/**
 * @law Thin disk around each hole of a pair, H/r = 0.1: viscous drift dr/dt = −1.5 α (H/r)² √(M/r),
 *      and locally isothermal pressure P = cs²ρ with cs² = (H/r)² M/r (the shock
 *      viscosity does not depend on it).
 * Source: https://doi.org/10.1088/0004-637X/783/2/134 (Farris et al. 2014: circumbinary accretion,
 *      disks of H/r = 0.1 around each hole, locally isothermal). The drift rate: Shakura-Sunyaev, as
 *      src/physics/viscosity.law.test.ts.
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { expect, test } from 'vitest';
import { PAIR_DISK_ASPECT } from '../../physics/types.ts';

test('the drawn gas of a pair drifts and presses as a thin disk', async () => {
  expect(PAIR_DISK_ASPECT).toBe(0.1);
  const server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
    await page.waitForFunction(() => 'pairDrift' in window);
    const check = (name: string) => page.evaluate((fn) => (window as unknown as Record<string, () => Promise<unknown>>)[fn](), name);
    expect(Math.abs((await check('pairDrift')) as number - 1), 'drift').toBeLessThan(0.05);
    for (const error of (await check('pairPressure')) as number[]) expect(error, 'pressure').toBeLessThan(0.05);
  } finally {
    await browser.close();
    await server.close();
  }
}, 240_000);
