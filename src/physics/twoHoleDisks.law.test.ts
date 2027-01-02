/**
 * @law A companion cuts a hole's disk at the tidal truncation radius (Pichardo, Sparke &
 *      Aguilar 2005, eq. 6): 0.30 of the separation for the disk of
 *      mass 25 and 0.22 for the disk of mass 12. A disk exists only
 *      outside the innermost stable orbit, 3 horizon radii (6 units for mass 25). So a hole that
 *      the user places starts on a circle. An orbit that dives to 11 units cuts the disk to
 *      about 3 units, and no disk can survive.
 *      Tolerance: the hole ploughs through the disk gas and loses some speed, so it keeps 80%
 *      of the distance of the click (measured 29.5 of 30; the dive orbit reached 10.8).
 *      Gas supplied to a hole with a companion arrives inside that radius, and the disk a new
 *      hole brings ends there.
 * Source: https://doi.org/10.1111/j.1365-2966.2005.08905.x
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { createSeededRng } from './rng.ts';
import { addDiskAround, loadScenePreset } from '../scenes/presets.ts';

const distance = (a: { posX: number; posY: number; posZ: number }, x: number, y: number, z: number) =>
  Math.hypot(a.posX - x, a.posY - y, a.posZ - z);

const truncation = (own: number, other: number, a: number) => {
  const q = Math.cbrt(own / other);
  return a * (0.49 * q * q / (0.6 * q * q + Math.log(1 + q))) * 0.733 *
    (Math.min(own, other) / (own + other)) ** 0.07;
};

function tap(r: number) {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'gargantua', 6000);
  Object.assign(engine.config, { viscosityAlpha: 0.08, enableAccretionFeed: true });
  engine.bodies[1].active = false; // the star is not part of this law
  const main = engine.bodies[0];
  const x = main.posX + r, y = main.posY, z = main.posZ;
  const [velX, velY, velZ] = engine.launchVelocity(x, y, z, 0, 0, 0, 12, 12);
  const added = engine.addBody({
    name: 'B', kind: 'black_hole', mass: 12, radius: 0.6, posX: x, posY: y, posZ: z, velX, velY, velZ,
    colorTemp: 6800, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 2.6, diskOuterMul: 9.5, spin: 0.8,
  })!;
  const had = Uint8Array.from(engine.particles.flags);
  addDiskAround(engine, added, createSeededRng(7), 1);
  const brought = [...had.keys()].filter((i) => !had[i] && engine.particles.flags[i]);
  engine.recentre();
  engine.initializeState();
  return { engine, main, added, brought };
}

describe('Disks of two holes', () => {
  it('a tapped hole keeps its distance: a circle, not a dive', () => {
    const { engine, main, added } = tap(30);
    let closest = Infinity;
    for (let s = 0; s < 60 * 120; s++) {
      engine.step(engine.config.fixedDt);
      closest = Math.min(closest, distance(added, main.posX, main.posY, main.posZ));
    }
    // The hole ploughs through the disk gas and loses some speed: measured 29.5 of 30.
    // 24 = 80 % is our tolerance; the dive orbit reached 10.8.
    expect(closest).toBeGreaterThan(24);
  }, 300_000);

  it('the supply of a hole with a companion stays inside its truncation radius', () => {
    const { engine, main, added } = tap(30);
    const p = engine.particles, limit = truncation(main.mass, added.mass, distance(added, main.posX, main.posY, main.posZ));
    // The supply itself, called as the capture step calls it: 200 returns to the heavier hole.
    const supply = engine as unknown as { respawnInAccretionStream(i: number, hole: typeof main): void };
    for (let i = 0; i < 200; i++) {
      supply.respawnInAccretionStream(i, main);
      expect(distance(main, p.posX[i], p.posY[i], p.posZ[i])).toBeLessThan(1.05 * limit);
    }
  });

  it('the disk a new hole brings ends at the truncation radius', () => {
    const { engine, main, added, brought } = tap(30);
    const p = engine.particles;
    const limit = truncation(added.mass, main.mass, distance(added, main.posX, main.posY, main.posZ));
    expect(brought.length).toBeGreaterThan(1000);
    const far = brought.filter((i) => distance(added, p.posX[i], p.posY[i], p.posZ[i]) > 1.05 * limit);
    expect(far).toEqual([]);
  });

  it('a pair too close for a disk gets no new gas', () => {
    const { engine, main, added } = tap(12);
    const p = engine.particles;
    const supply = engine as unknown as { respawnInAccretionStream(i: number, hole: typeof main): void };
    supply.respawnInAccretionStream(0, main);
    expect(p.flags[0]).toBe(0);
    expect(addDiskAround(engine, added, createSeededRng(7), 1)).toBe(0);
  });
});
