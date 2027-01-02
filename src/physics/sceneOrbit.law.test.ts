/**
 * @law A thin accretion disk holds far less mass than its hole: it is gravitationally
 *      stable only while M_disk / M_hole stays below its aspect ratio H/r (Toomre 1964).
 *      A star that crosses such a disk sweeps a small part of its own mass at each crossing,
 *      so drag changes its orbit only over many revolutions (Syer, Clarke & Rees 1991).
 *      Tolerance: here a crossing sweeps 0.2% of the star's mass (mean surface density
 *      times its cross-section), so one revolution keeps more than 93% of the angular momentum.
 * Source: https://doi.org/10.1086/147861
 * Source: https://doi.org/10.1093/mnras/250.3.505
 *
 *      A hole added beside the hole gets a bound orbit. Its orbit shrinks by gravitational
 *      radiation (Peters 1964) and by the energy that the disk and the star take. By his formula
 *      an orbit from 30 in to 11 with masses 25 and 12 lasts 408 scene seconds at c = 5.
 *      Tolerance: no merger in half of that time, never closer than 1.5 times touching,
 *      never farther than 1.5 times the distance of the click.
 * Source: https://doi.org/10.1103/PhysRev.136.B1224
 */
import { describe, expect, it } from 'vitest';
import { addDiskAround, loadScenePreset } from '../scenes/presets.ts';
import { createSeededRng, PhysicsEngine } from './engine.ts';
import type { MassiveBody } from './types.ts';

const SECONDS = 120; // more than one revolution of the scene star (about 80 s)

/** The one-hole scene as the user opens it. */
function scene() {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'gargantua', 25_000);
  const hole = engine.bodies.find((b) => b.active && b.kind === 'black_hole')!;
  return { engine, hole };
}

/** Specific angular momentum of `body` about `hole`. */
function momentum(hole: MassiveBody, body: MassiveBody) {
  const x = body.posX - hole.posX, y = body.posY - hole.posY, z = body.posZ - hole.posZ;
  const u = body.velX - hole.velX, v = body.velY - hole.velY, w = body.velZ - hole.velZ;
  return Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u);
}

/** Runs the scene and returns the closest distance and the part of the angular momentum that stays. */
function follow({ engine, hole }: ReturnType<typeof scene>, body: MassiveBody) {
  const start = momentum(hole, body);
  let closest = Infinity;
  for (let i = 0; i < SECONDS / engine.config.fixedDt && body.active; i++) {
    engine.step(engine.config.fixedDt);
    closest = Math.min(closest, Math.hypot(body.posX - hole.posX, body.posY - hole.posY, body.posZ - hole.posZ));
  }
  return { closest, kept: momentum(hole, body) / start };
}

describe('a star in the one-hole scene with its disk', () => {
  it('crosses a disk of at most 1% of the hole', () => {
    const { engine, hole } = scene();
    const p = engine.particles;
    expect(p.mass.subarray(0, p.count).reduce((a, b) => a + b, 0) / hole.mass).toBeLessThan(0.0101);
  });

  it('stays on its orbit: the scene star', () => {
    const placed = scene();
    const star = placed.engine.bodies.find((b) => b.active && b.kind === 'star')!;
    const { closest, kept } = follow(placed, star);
    expect(star.active).toBe(true);
    expect(closest).toBeGreaterThan(2 * placed.hole.radius);
    expect(kept).toBeGreaterThan(0.93);
  }, 600_000);

  it('stays on its orbit: a star that the user adds with a click', () => {
    const placed = scene();
    const { engine, hole } = placed;
    const mass = 1.5, x = hole.posX - 22, z = hole.posZ;
    const [velX, velY, velZ] = engine.launchVelocity(x, 0, z, 0, 0, 0, 0, mass);
    const star = engine.addBody({ ...hole, name: 'tapped', kind: 'star', mass, radius: Math.cbrt(mass) * 1.6,
      posX: x, posY: 0, posZ: z, velX, velY, velZ, colorTemp: 7000, diskInnerMul: 0, diskOuterMul: 0, spin: 0 })!;
    const { closest, kept } = follow(placed, star);
    expect(star.active).toBe(true);
    expect(closest).toBeGreaterThan(2 * hole.radius);
    expect(kept).toBeGreaterThan(0.93);
  }, 600_000);

  // The disk and the star take energy too, so the bound is half of the Peters time.
  it('a hole that the user adds orbits the hole and does not fall into it', () => {
    const { engine, hole } = scene();
    const mass = 12, x = hole.posX - 30, z = hole.posZ;
    const [velX, velY, velZ] = engine.launchVelocity(x, 0, z, 0, 0, 0, mass, mass);
    const added = engine.addBody({ ...hole, name: 'added', mass, radius: 0.6, posX: x, posY: 0, posZ: z,
      velX, velY, velZ })!;
    addDiskAround(engine, added, createSeededRng(2));
    let closest = Infinity, farthest = 0;
    for (let i = 0; i < 204 / engine.config.fixedDt; i++) {
      engine.step(engine.config.fixedDt);
      const distance = Math.hypot(added.posX - hole.posX, added.posY - hole.posY, added.posZ - hole.posZ);
      closest = Math.min(closest, distance);
      farthest = Math.max(farthest, distance);
    }
    expect(engine.mergers).toBe(0);
    expect(closest).toBeGreaterThan(1.5 * (hole.radius + added.radius));
    expect(farthest).toBeLessThan(45);
  }, 900_000);
});
