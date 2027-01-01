/**
 * @law A star and a planet pull the gas: G M d / r^3 outside the body, and gas that reaches its
 *      surface stays there. The WebGPU gas must move as the CPU gas does from the same start.
 * Source: https://doi.org/10.1093/mnras/181.3.375 (Gingold & Monaghan 1977: gas parcels move by
 *      the gravity of bodies and by pressure; here the pressure is off). The even density inside
 *      a body and the stay on its surface are the CPU engine's own rules (engine.ts).
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { expect, test } from 'vitest';

/** Largest distance between the two engines. The body must move a probe 8 times as far. */
const TOLERANCE = 0.04;

test('a star and a planet pull the WebGPU gas as they pull the CPU gas', async () => {
  const server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
    for (const body of [
      { kind: 'star' as const, mass: 5, radius: 1.5 },
      { kind: 'planet' as const, mass: 2, radius: 0.6 },
    ]) {
      const out = await page.evaluate((body) => (window as unknown as {
        bodyPull: (b: typeof body) => Promise<Pull>;
      }).bodyPull(body), body);
      const alive = out.cpu.filter((p) => p !== null).length;
      let worst = 0, moved = 0;
      out.cpu.forEach((c, i) => {
        const g = out.gpu[i];
        expect(g === null, `${body.kind}: parcel ${i} swallowed on one engine only`).toBe(c === null);
        if (!c || !g) return;
        worst = Math.max(worst, Math.hypot(c[0] - g[0], c[1] - g[1], c[2] - g[2]));
        const f = out.free[i]!;
        moved = Math.max(moved, Math.hypot(c[0] - f[0], c[1] - f[1], c[2] - f[2]));
      });
      console.log(`${body.kind}: engines differ by ${worst.toFixed(4)}, the body moves gas by ${moved.toFixed(3)}, ${out.cpu.length - alive} swallowed`);
      // The body matters far more than the tolerance, and some parcels reach its surface.
      expect(moved).toBeGreaterThan(8 * TOLERANCE);
      expect(alive).toBeLessThan(out.cpu.length);
      expect(worst).toBeLessThan(TOLERANCE);
    }
  } finally {
    await browser.close();
    await server.close();
  }
}, 120_000);

type Pull = Record<'cpu' | 'gpu' | 'free', ([number, number, number] | null)[]>;
