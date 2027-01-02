/**
 * @law Mass is conserved: what leaves the gas is what a hole gains plus what only feeds its jet.
 *      Supplied ring and stream gas is made of test particles (ringSupply.law.test.ts): it feeds the
 *      jet and gives no weight. Where the gas of the graphics card runs, it alone is counted.
 * Source: https://doi.org/10.1093/mnras/stt1787
 */
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from '../../physics/engine.ts';

function nearHole(cardGas: boolean) {
  const engine = new PhysicsEngine({ enableTidalDisruption: false });
  engine.reset(1);
  engine.addBody({ name: 'hole', kind: 'black_hole', mass: 10, radius: 0, posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0,
    velZ: 0, colorTemp: 0, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 0, diskOuterMul: 0, spin: 0.9 });
  const hole = engine.bodies[0];
  engine.particles.setParticle(0, 1.5 * hole.radius, 0, 0, 0, 0, 0, 5000, 0.01);
  engine.initializeState();
  engine.cardGas = cardGas;
  const mass = hole.mass;
  engine.step(1 / 120);
  return { engine, hole, gained: hole.mass - mass };
}

describe('Gas mass into a hole', () => {
  it('is counted by the CPU only where the gas of the card does not run', () => {
    const cpu = nearHole(false);
    expect(cpu.gained).toBeCloseTo(0.01, 6);
    expect(cpu.engine.jetPower(cpu.hole.id)).toBeGreaterThan(0);
    const card = nearHole(true);
    expect(card.gained).toBe(0);
    expect(card.engine.jetPower(card.hole.id)).toBe(0);
    expect(card.hole.absorbedCount).toBe(1);
  });

  it('gives the card count its weight to the hole and all of it to the jet', () => {
    const { engine, hole } = nearHole(true);
    const mass = hole.mass;
    // 0.03 fell, 0.01 of it weighed with momentum 0.005 along x.
    engine.gasFell(hole.id, 0.03, 0.01, 0.005, 0, 0);
    expect(hole.mass - mass).toBeCloseTo(0.01, 9);
    expect(hole.velX).toBeCloseTo(0.005 / (mass + 0.01), 6);
    engine.step(1 / 120);
    const fed = engine.jetPower(hole.id);
    expect(fed).toBeGreaterThan(0);
    // No falling gas, no jet: the average runs out.
    for (let s = 0; s < 120 * 60; s++) engine.step(1 / 120);
    expect(engine.jetPower(hole.id)).toBeLessThan(0.05 * fed);
  });

  it('counts each parcel of the card once, with the supply on and off', async () => {
    const server = await createServer({ server: { port: 4198 }, logLevel: 'error' });
    await server.listen();
    const browser = await chromium.launch({ executablePath: import.meta.env.CHROMIUM_PATH,
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
        '--use-webgpu-adapter=swiftshader'] });
    try {
      const page = await browser.newPage();
      await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
      await page.waitForFunction(() => 'fallen' in globalThis, null, { timeout: 30_000 });
      const out = await page.evaluate('window.fallen()') as Record<'off' | 'again' | 'on', {
        fell: { id: number; mass: number; weighed: number; px: number }[]; left: number; total: number }>
        & { merged: { id: number; mass: number }[] };
      // Each hole: 300 weighed parcels of 0.5 with vx 0.1 and 100 supplied of 0.25 inside 2 r_s.
      for (const [k, id] of [7, 9].entries()) {
        const f = out.off.fell[k];
        expect(f.id).toBe(id);
        expect(f.mass).toBeCloseTo(175, 0);
        expect(f.weighed).toBeCloseTo(150, 0);
        expect(f.px).toBeCloseTo(15, 0);
      }
      expect(out.off.left).toBeCloseTo(out.off.total - 350, 0);
      expect(out.again.fell).toEqual([]);
      // With the supply on the swallowed parcels come back weightless and keep their mass.
      expect(out.on.fell.reduce((sum, f) => sum + f.mass, 0)).toBeCloseTo(350, 0);
      expect(out.on.left).toBeCloseTo(out.on.total, 0);
      expect(out.merged.map((f) => f.id)).toEqual([5]);
      expect(out.merged[0]!.mass).toBeCloseTo(50, 0);
      // The jet's ring of a lone hole: 300 parcels of 0.5 at r = 5, each times its orbital speed.
      await page.waitForFunction(() => 'inflowRing' in globalThis);
      const ring = await page.evaluate('window.inflowRing()') as { id: number; flux: number };
      expect(ring.id).toBe(3);
      expect(ring.flux / (150 * Math.sqrt(16 * 5) / (5 - 1.28))).toBeCloseTo(1, 2);
    } finally {
      await browser.close();
      await server.close();
    }
  }, 60_000);
});
