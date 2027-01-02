/**
 * @law A parcel's light is counted once: gas that the ray-traced column of the disk already holds is not added
 *      to the picture again (a column sums each particle once).
 * Source: https://arxiv.org/abs/0709.0832 (Price 2007, SPLASH, column-integrated rendering)
 */
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';

it('dims card gas inside the ray-traced disk and leaves gas beside it', async () => {
  const server = await createServer({ server: { port: 4198 }, logLevel: 'error' });
  await server.listen();
  const browser = await chromium.launch({ executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
      '--use-webgpu-adapter=swiftshader'] });
  try {
    const page = await browser.newPage();
    await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
    await page.waitForFunction(() => 'sheet' in globalThis);
    const out = await page.evaluate('window.sheet()') as { inside: number; beside: number; off: number; error: string };
    expect(out.error).toBe('');
    // Light of the drawn ring against the same ring with no disk sheet.
    expect(out.inside).toBeLessThan(0.2);
    expect(out.beside).toBeGreaterThan(0.95);
    expect(out.off).toBeGreaterThan(0.95);
  } finally {
    await browser.close();
    await server.close();
  }
}, 120_000);
