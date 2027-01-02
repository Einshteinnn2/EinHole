// Adding a second hole must not show the CPU disk parcels as grains while the card gets ready.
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
