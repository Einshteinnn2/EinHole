/**
 * @law A lone hole pulls its disk by Paczyński-Wiita, and friction takes the orbit speed the same
 *      way on both engines: the WebGPU disk must move as the CPU disk does from the same start.
 * Source: https://arxiv.org/abs/0904.0913
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { expect, test } from 'vitest';

/** Largest distance between the two engines. The hole must bend a probe's path 8 times as far. */
const TOLERANCE = 0.04;
/** Strong friction (Shakura-Sunyaev α at its upper end), so that 4 s of scene time show it. */
const ALPHA = 1;

type Point = [number, number, number];
type Disk = Record<'cpu' | 'gpu' | 'line', (Point | null)[]>;

const far = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const shift = (to: Point, from: Point): Point => [to[0] - from[0], to[1] - from[1], to[2] - from[2]];

test('the disk of one hole moves on the card as it does on the CPU', async () => {
  const server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
    await page.waitForFunction(() => 'diskPull' in window);
    const run = (alpha: number) => page.evaluate((alpha) => (window as unknown as {
      diskPull: (alpha: number) => Promise<Disk>;
    }).diskPull(alpha), alpha);
    const smooth = await run(0), rough = await run(ALPHA);
    let worst = 0, bent = 0, rubbed = 0, apart = 0;
    rough.cpu.forEach((c, i) => {
      const g = rough.gpu[i], c0 = smooth.cpu[i], g0 = smooth.gpu[i];
      expect([c, g, c0, g0], `parcel ${i} lost on one engine`).not.toContain(null);
      worst = Math.max(worst, far(c!, g!), far(c0!, g0!));
      bent = Math.max(bent, far(c0!, smooth.line[i]!));
      // Friction alone: each engine against itself, so that the error of gravity cancels.
      rubbed = Math.max(rubbed, far(c!, c0!));
      apart = Math.max(apart, far(shift(c!, c0!), shift(g!, g0!)));
    });
    console.log(`disk: engines differ by ${worst.toFixed(4)}, the hole bends a path by ${bent.toFixed(3)}; `
      + `friction moves ${rubbed.toFixed(3)}, engines differ in it by ${apart.toFixed(4)}`);
    expect(bent).toBeGreaterThan(8 * TOLERANCE);
    expect(worst).toBeLessThan(TOLERANCE);
    expect(apart).toBeLessThan(rubbed / 8);
  } finally {
    await browser.close();
    await server.close();
  }
}, 120_000);
