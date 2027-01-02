/**
 * @law The gas that weighs pulls on itself: every parcel feels G m d / (r^2 + s^2)^(3/2) from every
 *      other one, as in the engine. Test gas (negative mass) neither pulls nor is pulled. Above 2048
 *      parcels the card sums a sample of the sources and scales their mass up.
 * Source: https://arxiv.org/abs/astro-ph/0202512 (Dehnen 2002: softened mutual gravity, equation 1)
 */
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const G = 2, SOFTENING = 0.05, PERIOD = 96;
/** Two periods of uneven steps, as on a device that stalls: one step is twenty times the others. */
const STEPS = Array.from({ length: 2 * PERIOD }, (_, k): number => (k === 30 ? 1e-2 : 5e-4));
/** A parcel is kicked at step i % 96 of each period: by then the gas has felt this long a pull. */
const felt = (i: number) => STEPS.slice(0, PERIOD + (i % PERIOD) + 1).reduce((a, b) => a + b, 0);
/** The card's own floor of the softening, where parcels stand for a continuous gas. */
const FLOOR = 0.25;

/** A disk from 6 to 31 about the origin, as in the scene of one hole: x, y, z, signed mass. */
function disk(count: number, total: number): [number, number, number, number][] {
  let s = 11;
  const random = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  return Array.from({ length: count }, () => {
    const r = 6 + 25 * random(), a = 2 * Math.PI * random(), y = random() + random() + random() - 1.5;
    return [r * Math.cos(a), 2 * y, r * Math.sin(a), total / count];
  });
}

/** The direct sum of the law over every weighing parcel, independent of the card. */
function exact(list: [number, number, number, number][], i: number): [number, number, number] {
  const [x, y, z] = list[i];
  const a: [number, number, number] = [0, 0, 0];
  list.forEach(([px, py, pz, m], j) => {
    if (j === i || m <= 0) return;
    const dx = px - x, dy = py - y, dz = pz - z;
    const d2 = dx * dx + dy * dy + dz * dz + SOFTENING ** 2 + FLOOR ** 2;
    const k = (G * m) / (d2 * Math.sqrt(d2));
    a[0] += k * dx; a[1] += k * dy; a[2] += k * dz;
  });
  return a;
}

describe('Self-gravity of the gas of the card', () => {
  let server: ViteDevServer, browser: Browser, page: Page;
  beforeAll(async () => {
    server = await createServer({ server: { port: 4198 }, logLevel: 'error' });
    await server.listen();
    browser = await chromium.launch({ executablePath: import.meta.env.CHROMIUM_PATH,
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
        '--use-webgpu-adapter=swiftshader'] });
    page = await browser.newPage();
    await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
    await page.waitForFunction(() => 'selfGravity' in globalThis, null, { timeout: 30_000 });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  /** The acceleration of each parcel, from the speed it gains at rest. */
  async function card(list: [number, number, number, number][], denser = 1, dts = STEPS,
    pulled = felt): Promise<[number, number, number][]> {
    const data = list.flatMap(([x, y, z, m]) => [x, y, z, 1, 0, 0, 0, m]);
    const out = await page.evaluate(([data, model]) => (globalThis as unknown as
      { selfGravity(d: unknown, m: unknown): Promise<number[]> }).selfGravity(data, model),
    [data, { G, softening: SOFTENING, dts, denser }] as const);
    return list.map((_, i) => [0, 1, 2].map((k) => out[i * 8 + 4 + k] / pulled(i)) as [number, number, number]);
  }

  it('is the direct sum for a gas of few parcels, over uneven steps, and leaves test gas out', async () => {
    // Every fourth parcel is supplied test gas.
    const list = disk(1500, 2.5).map((p, i) => (i % 4 ? p : [p[0], p[1], p[2], -p[3]] as typeof p));
    // The gas slider at three after the parcels were made: every mass counts three times.
    const got = await card(list, 3);
    const want = list.map((p, i) => (p[3] > 0 ? exact(list, i).map((a) => 3 * a) : [0, 0, 0]));
    const rms = Math.sqrt(want.reduce((s, a) => s + a[0] ** 2 + a[1] ** 2 + a[2] ** 2, 0) / list.length);
    let worst = 0;
    got.forEach((a, i) => (worst = Math.max(worst, Math.hypot(...a.map((v, k) => v - want[i][k])))));
    expect(rms).toBeGreaterThan(1e-3);
    // f32 parcels that move by a*t^2 during the steps.
    expect(worst / rms).toBeLessThan(0.01);
  }, 60_000);

  it('kicks every parcel within 1.6 s of scene time at ten times the speed', async () => {
    const list = disk(1500, 2.5);
    // Ten steps of speed 10 at 60 frames a second, ten phases each: phases 0 to 3 are kicked twice.
    const dt = 1 / 6;
    const got = await card(list, 1, Array<number>(10).fill(dt), (i) => {
      const p = i % PERIOD;
      return (p < 4 ? 10 : Math.floor(p / 10) + 1) * dt;
    });
    const want = list.map((_, i) => exact(list, i));
    const rms = Math.sqrt(want.reduce((s, a) => s + a[0] ** 2 + a[1] ** 2 + a[2] ** 2, 0) / list.length);
    const error = got.reduce((s, a, i) => s + a.reduce((t, v, k) => t + (v - want[i][k]) ** 2, 0), 0);
    // A mean over the parcels: the closest pairs change their pull as they move during 1.7 s.
    expect(Math.sqrt(error / list.length) / rms).toBeLessThan(0.02);
  }, 60_000);

  it('keeps the pull of each ring for a whole disk, where the sources are a sample', async () => {
    const list = disk(20000, 2.5);
    const got = await card(list);
    for (const [lo, hi] of [[8, 11], [11, 15], [15, 20], [20, 26]]) {
      let want = 0, have = 0, n = 0;
      list.forEach(([x, , z], i) => {
        const r = Math.hypot(x, z);
        if (i % 20 || r < lo || r >= hi) return;
        const a = exact(list, i);
        want += (a[0] * x + a[2] * z) / r;
        have += (got[i][0] * x + got[i][2] * z) / r;
        n++;
      });
      expect(n).toBeGreaterThan(30);
      // The pull itself is 0.004 to 0.008 here and the sample is off by 0.001 at most.
      expect(Math.abs(have - want) / n).toBeLessThan(0.0014);
    }
  }, 120_000);
});
