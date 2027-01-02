/**
 * @law The gas of the graphics card heats as the engine's does: squeezed gas gets hotter (T ∝ ρ^(2/3)),
 *      a calm disk does not, and gas near a hole is hotter than gas far from it.
 * Source: https://doi.org/10.1093/mnras/stv1290 (Tsukamoto et al. 2015: adiabatic monatomic gas)
 * Source: https://doi.org/10.1146/annurev.aa.19.090181.001033 (Pringle 1981: a disk is hotter inward)
 */
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';

it('heats squeezed gas, keeps a calm disk cool and shows inner gas hotter', async () => {
  const server = await createServer({ server: { port: 4199 }, logLevel: 'error' });
  await server.listen();
  const browser = await chromium.launch({ executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
      '--use-webgpu-adapter=swiftshader'] });
  try {
    const page = await browser.newPage();
    await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
    await page.waitForFunction(() => 'heating' in globalThis);
    const out = await page.evaluate('window.heating()') as
      { squeezed: number; letGo: number; calm: [number, number]; inner: number; outer: number;
        hot: number; cold: number; reborn: number; forgot: number; error: string };
    expect(out.error).toBe('');
    expect(out.squeezed).toBeGreaterThan(1.3);
    expect(out.letGo).toBeLessThan(out.squeezed - 0.2);
    expect(out.calm[0]).toBeGreaterThan(0.9);
    expect(out.calm[1]).toBeLessThan(1.1);
    // The heat reaches the screen, and a new parcel in a hot one's place takes none of it.
    expect(out.hot).toBeGreaterThan(1.05 * out.cold);
    expect(Math.abs(out.reborn - out.cold)).toBeLessThan(0.2 * (out.hot - out.cold));
    expect(out.forgot).toBeCloseTo(1, 2);
    // Blue over red of the drawn light.
    expect(out.inner).toBeGreaterThan(1.2 * out.outer);
  } finally {
    await browser.close();
    await server.close();
  }
}, 120_000);
