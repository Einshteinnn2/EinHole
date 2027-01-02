/**
 * @law Viscous drag of a thin α-disk: in a time h a parcel loses the share 0.75 α (H/r)² v_t h / r of
 *      its tangential velocity v_t, at most 0.02. The engine (CPU) and the WebGPU gas must run the same
 *      source of this law.
 * Source: https://doi.org/10.1146/annurev.aa.19.090181.001033 (Pringle 1981, accretion discs:
 *      v_r = −1.5 α (H/r)² v_K, and dl/dt = l v_r / (2r) for a Keplerian orbit). The 0.02 cap is our
 *      numerical choice.
 * Tolerance: 2e-6 relative. The GPU works in 32 bits: WGSL allows 2.5 ULP for the division and rounds
 *      each of the four products, so the error stays under about 6 ULP of 1.2e-7.
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { expect, test } from 'vitest';
import type { drag } from '../../../scripts/drag-probe.ts';
import { dragShare } from '../../physics/laws.ts';
import { MOVE } from './gas.wgsl.ts';

// [α, H/r, tangential speed, h, r]: 32-bit values, so that both sides get the same numbers.
const CASES = [0.01, 0.1, 0.25, 1].flatMap((alpha) => [0.1, 0.3].flatMap((aspect) =>
  [0.001, 0.7, 5, 2000].flatMap((speed) => [0.1, 1.7, 40].map((r) =>
    [alpha, aspect, speed, 1 / 120, r].map(Math.fround) as [number, number, number, number, number]))));
const reference = ([alpha, aspect, speed, h, r]: number[]) => Math.min(0.02, 0.75 * alpha * aspect ** 2 * speed * h / r);

test('the CPU drag follows the α-disk rate and its cap', () => {
  for (const c of CASES) expect(dragShare(...c)).toBeCloseTo(reference(c), 12);
  expect(CASES.filter((c) => dragShare(...c) === 0.02).length).toBeGreaterThan(0);
});

test('the gas shader takes the drag from the same source', () => {
  expect(MOVE).toContain('fn dragShare(');
  expect(MOVE).toContain('dragShare(params.alphas[owner], aspect, length(tangent), h, r)');
  expect(MOVE).not.toContain('0.75 * params.alphas');
});

test('the GPU gives the CPU result, and TypeGPU writes into the pipeline\'s own buffer', async () => {
  const server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
    await page.waitForFunction(() => 'drag' in window);
    const out = await page.evaluate((cases) => (window as unknown as { drag: typeof drag }).drag(cases), CASES);
    expect(out.error).toBeUndefined();
    expect(out.sameBuffer).toBe(true);
    const worst = Math.max(...CASES.map((c, k) => Math.abs(out.gpu[k]! / dragShare(...c) - 1)));
    console.log(`drag: ${CASES.length} cases, worst CPU/GPU relative difference ${worst.toExponential(2)}`);
    expect(worst).toBeLessThan(2e-6);
  } finally {
    await browser.close();
    await server.close();
  }
}, 240_000);

test('the α of one hole drags its own disk only', async () => {
  const server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
    await page.waitForFunction(() => 'ownViscosity' in window);
    const run = (alpha: number) => page.evaluate((a) => (window as unknown as {
      ownViscosity: (alpha: number) => Promise<number[]>;
    }).ownViscosity(a), alpha);
    const none = await run(0), first = await run(1);
    const half = none.length / 2;
    // The same run twice is the same numbers, so the other disk must match exactly.
    expect(first.slice(half)).toEqual(none.slice(half));
    expect(first.slice(0, half)).not.toEqual(none.slice(0, half));
  } finally {
    await browser.close();
    await server.close();
  }
}, 240_000);
