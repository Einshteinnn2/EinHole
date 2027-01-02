/**
 * @law Mass is conserved: what leaves the gas is what a hole gains plus what only feeds its jet.
 *      Supplied ring and stream gas is made of test particles (ringSupply.law.test.ts): it feeds the
 *      jet and gives no weight. Where the gas of the graphics card runs, it alone is counted, for
 *      holes and for stars. Gas that stays on a star adds its mass and momentum, and feeds no jet.
 * Source: https://doi.org/10.1093/mnras/stt1787
 */
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from '../../physics/engine.ts';
import { PARTICLE_FLAG_TIDAL } from '../../physics/particlePool.ts';
import { dragShare } from '../../physics/laws.ts';
import { DISK_ASPECT } from '../../physics/types.ts';
import { Places } from './fallen.ts';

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
    // The parcel sleeps: the card reports it (gasAsleep.law.test.ts).
    expect(card.engine.gasAsleep).toBe(true);
    expect(card.hole.absorbedCount).toBe(0);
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

  it('gives a star the card count, and nothing of the CPU copy', () => {
    const engine = new PhysicsEngine({ enableTidalDisruption: false });
    engine.reset(1);
    engine.addBody({ name: 'star', kind: 'star', mass: 1, radius: 2, posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0,
      velZ: 0, colorTemp: 5000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 0, diskOuterMul: 0, spin: 0 });
    const star = engine.bodies[0];
    engine.particles.setParticle(0, 1, 0, 0, 0, 0, 0, 5000, 0.01);
    engine.initializeState();
    engine.cardGas = true;
    const mass = star.mass, radius = star.radius;
    engine.step(1 / 120);
    expect(engine.particles.flags[0] & 1).toBe(0);
    expect(star.mass).toBe(mass);
    // The parcel pulled the star before it landed.
    const momentum = star.velX * mass;
    engine.gasFell(star.id, 0, 0.01, 0.005, 0, 0);
    expect(star.mass - mass).toBeCloseTo(0.01, 9);
    expect(star.velX).toBeCloseTo((momentum + 0.005) / (mass + 0.01), 9);
    // Same mean density, and no jet: nothing fell into a hole.
    expect(star.radius).toBeCloseTo(radius * Math.cbrt((mass + 0.01) / mass), 9);
    expect(engine.jetPower(star.id)).toBe(0);
  });

  const star = (engine: PhysicsEngine, x: number) => engine.addBody({ name: 'star', kind: 'star', mass: 1, radius: 2,
    posX: x, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0, colorTemp: 5000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0,
    diskInnerMul: 0, diskOuterMul: 0, spin: 0 })!;

  it('leaves torn gas that lands on a star to the CPU, which alone holds it', () => {
    const engine = new PhysicsEngine({ enableTidalDisruption: false });
    engine.reset(1);
    const body = star(engine, 0);
    engine.particles.setParticle(0, 1, 0, 0, 0, 0, 0, 5000, 0.01);
    engine.particles.flags[0] |= PARTICLE_FLAG_TIDAL;
    engine.initializeState();
    engine.cardGas = true;
    engine.step(1 / 120);
    expect(body.mass).toBeCloseTo(1.01, 9);
  });

  it('gives the counts of a star that is gone to the body that took its place, not to a far hole', () => {
    const engine = new PhysicsEngine({ enableTidalDisruption: false });
    engine.reset(1);
    const gone = star(engine, 0), survivor = star(engine, 0.5);
    const hole = engine.addBody({ ...gone, name: 'hole', kind: 'black_hole', mass: 25, posX: 100 })!;
    gone.active = false;
    engine.gasFell(gone.id, 0, 0.01, 0, 0, 0);
    expect([survivor.mass, hole.mass]).toEqual([1.01, 25]);
    // The star fell into the hole: its gas goes there too, with no flare and no jet.
    survivor.active = false;
    engine.gasFell(gone.id, 0, 0.01, 0, 0, 0);
    expect(hole.mass).toBeCloseTo(25.01, 9);
    expect([hole.flareEnergy, hole.absorbedCount, engine.jetPower(hole.id)]).toEqual([0, 0, 0]);
  });

  it('does not give a new body the place whose counts are on the way', () => {
    const places = new Places(4);
    expect(places.take([7, 8])).toEqual([0, 1]);
    expect(places.take([8, 9])).toEqual([1, 2]);
    // Only when no place was never used, a left one is taken again.
    expect(places.take([8, 9, 10])).toEqual([1, 2, 3]);
    expect(places.take([8, 9, 10, 11])).toEqual([1, 2, 3, 0]);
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
        & { merged: { id: number; mass: number }[] }
        & { star: { id: number; mass: number; weighed: number; px: number; py: number; pz: number }[] };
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
      // Two stars, each with weighed parcels of 0.5 and 100 supplied ones of 0.25 inside its radius.
      expect(out.star.map((f) => [f.id, f.mass])).toEqual([[11, 0], [12, 0]]);
      for (const [k, [weighed, px, py, pz]] of [[100, 10, 0, 0], [50, 5, 10, -15]].entries()) {
        const f = out.star[k]!;
        for (const [got, want] of [[f.weighed, weighed], [f.px, px], [f.py, py], [f.pz, pz]]) {
          expect(got).toBeCloseTo(want!, 0);
        }
      }
      // Newton's third law: each body takes m M dt / r^2 toward the gas with mass, none toward test gas.
      type Push = { id: number; px: number; py: number; pz: number };
      const { gravity: push, heavy, drag, light } = await page.evaluate('window.push()') as
        { gravity: Push[]; heavy: Push[]; drag: number; light: Push[] };
      expect(push.map((p) => p.id)).toEqual([7, 11]);
      for (const [k, px] of [100 * 0.5 * 16 / 10 ** 2 / 240, -100 * 0.5 * 2 / 20 ** 2 / 240].entries()) {
        expect(push[k]!.px / px).toBeCloseTo(1, 2);
        expect(Math.hypot(push[k]!.py, push[k]!.pz)).toBeLessThan(Math.abs(px) * 0.01);
      }
      expect(heavy[0]!.px / (100 * 0.5 * 10000 / 10 ** 2 / 100)).toBeCloseTo(1, 2);
      // The hole takes what its disk takes from the gas (single disk, its aspect ratio).
      expect(drag / (100 * 0.5 * 2 * dragShare(0.5, DISK_ASPECT, 2, 1 / 240, 10))).toBeCloseTo(1, 2);
      expect(light[0]!.px / (-12800 * 0.5 * 0.02 / 30 ** 2 / 120)).toBeCloseTo(1, 1);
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
