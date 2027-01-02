/**
 * @law The column density of the disk is the mass of the gas summed along the disk normal. The card,
 *      where its gas runs, gives the ray shader the same grid as the CPU gives for the same parcels.
 * Source: https://arxiv.org/abs/0709.0832 (Price 2007, SPLASH: column density as the projected mass)
 */
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { ParticlePool, PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_ASLEEP } from '../../physics/particlePool.ts';
import { columnMass, type ColumnFrame } from './column.ts';

const COUNT = 4000;
const frame: ColumnFrame = {
  origin: [3, -1, 2], across: [1, 0, 0], down: [0, 0, 1], normal: [0, 1, 0],
  inner: 4, radius: 20, height: 0.8, side: 96,
};

/** x, y, z, mass: inside, outside, above the slab and in the hole; half of it supplied (negative mass). */
function parcels(): [number, number, number, number][] {
  let s = 7;
  const random = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  return Array.from({ length: COUNT }, (_, i) => {
    const r = 24 * Math.sqrt(random()), a = 2 * Math.PI * random();
    return [3 + r * Math.cos(a), -1 + 2.4 * (random() - 0.5), 2 + r * Math.sin(a), (i % 2 ? -1 : 1) * (0.001 + 0.002 * random())];
  });
}

describe('Column density of the gas of the card', () => {
  // The card takes the gas before its first grid is back: the disk must not be empty meanwhile.
  it('keeps the parcels that sleep on the CPU until the grid of the card is back', () => {
    const list = parcels();
    const grid = (flag: number) => {
      const pool = new ParticlePool(COUNT);
      list.forEach(([x, y, z, m], i) => pool.setParticle(i, x, y, z, 0, 0, 0, 0, Math.abs(m), flag));
      const cells = new Float32Array(frame.side ** 2);
      columnMass(pool, frame, cells);
      return cells;
    };
    expect(grid(PARTICLE_FLAG_ASLEEP)).toEqual(grid(PARTICLE_FLAG_ALIVE));
  });

  it('is the grid of the CPU for the same parcels', async () => {
    const list = parcels();
    const pool = new ParticlePool(COUNT);
    list.forEach(([x, y, z, m], i) => pool.setParticle(i, x, y, z, 0, 0, 0, 0, Math.abs(m), PARTICLE_FLAG_ALIVE));
    const cpu = new Float32Array(frame.side ** 2);
    columnMass(pool, frame, cpu);
    // The integral itself, independent of the grid: every parcel in the annulus counts m (1 - h^2).
    let expected = 0;
    for (const [x, y, z, m] of list) {
      const h = (y + 1) / frame.height, r = Math.hypot(x - 3, z - 2);
      if (Math.abs(h) < 1 && r > frame.inner && r < frame.radius) expected += Math.abs(m) * (1 - h * h);
    }
    const total = (cells: ArrayLike<number>) => Array.from(cells).reduce((a, b) => a + b, 0);
    // The grid drops the last half cell of the outer rim, where the disk has faded to nothing: 0.4 %.
    expect(total(cpu) / expected).toBeGreaterThan(0.99);
    expect(total(cpu) / expected).toBeLessThanOrEqual(1.000001);

    const server = await createServer({ server: { port: 4197 }, logLevel: 'error' });
    await server.listen();
    const browser = await chromium.launch({ executablePath: import.meta.env.CHROMIUM_PATH,
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
        '--use-webgpu-adapter=swiftshader'] });
    try {
      const page = await browser.newPage();
      await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
      await page.waitForFunction(() => 'column' in globalThis, null, { timeout: 30_000 });
      // A slider moved while a readback is on its way: the last frame asked is the one that arrives.
      const card = await page.evaluate(([list, frame]) => (globalThis as unknown as
        { column(l: unknown, f: unknown, first: unknown): Promise<number[]> })
        .column(list, frame, { ...frame, height: 2 * frame.height }), [list, frame] as const);
      // The card counts in units of 1/1024 of the mean parcel: each deposit is off by half a unit at most.
      const unit = total(list.map((p) => Math.abs(p[3]))) / COUNT / 1024;
      expect(card.length).toBe(cpu.length);
      let worst = 0;
      card.forEach((m, i) => (worst = Math.max(worst, Math.abs(m - cpu[i]))));
      // No cell of this seed takes 20 deposits: 10 units.
      expect(worst).toBeLessThan(10 * unit);
      expect(total(card) / total(cpu)).toBeCloseTo(1, 3);
    } finally {
      await browser.close();
      await server.close();
    }
  }, 60_000);
});
