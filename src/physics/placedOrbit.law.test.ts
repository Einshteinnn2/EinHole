/**
 * @law A body at rest in angular momentum falls; a circular orbit needs
 *      Omega^2 = G M / (r (r - rs)^2) in the Paczynski-Wiita potential.
 *      A tap places a star or planet with no drag: it must circle, not fall.
 * Source: https://arxiv.org/abs/0904.0913 (Abramowicz 2009, The Paczynski-Wiita potential)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';
import { launchVelocity } from './launch.ts';
import type { BodyKind } from './types.ts';

/** Places a light body as a tap does, then follows it for one reference period. */
function orbit(x: number, z: number, drag = 0, spinSign = 1, mass = 1e-3, radius = 0.05, kind: BodyKind = 'star') {
  const engine = new PhysicsEngine();
  engine.reset(5);
  const bh = hole(engine, 25, 0, 0);
  bh.spin = spinSign * Math.abs(bh.spin);
  const [velX, velY, velZ] = engine.launchVelocity(x, 0, z, drag, 0, 0, kind === 'black_hole' ? mass : 0, mass);
  const star = engine.addBody({ ...bh, name: kind, kind, mass, radius,
    posX: x, posY: 0, posZ: z, velX, velY, velZ })!;
  engine.initializeState();
  const distance = () => Math.hypot(star.posX - bh.posX, star.posY - bh.posY, star.posZ - bh.posZ);
  const r0 = distance();
  const period = 2 * Math.PI * Math.sqrt(r0 * (r0 - bh.radius) ** 2 / (engine.config.G * bh.mass));
  const steps = Math.round(period / engine.config.fixedDt);
  let min = r0, max = r0, angle = 0, last = Math.atan2(star.posZ - bh.posZ, star.posX - bh.posX);
  for (let i = 0; i < steps && star.active; i++) {
    engine.step(engine.config.fixedDt);
    const now = Math.atan2(star.posZ - bh.posZ, star.posX - bh.posX);
    angle += Math.atan2(Math.sin(now - last), Math.cos(now - last));
    last = now;
    min = Math.min(min, distance());
    max = Math.max(max, distance());
  }
  // Positive turns: the same sense as the disk gas, spin x disk normal.
  const sense = -Math.sign(bh.spin) * Math.sign(bh.diskNormalY);
  return { r0, min, max, turns: (sense * angle) / (2 * Math.PI) };
}

describe('a placed body', () => {
  it.each([[14, 8], [-20, 3], [0, -12]])('circles after a tap at (%f, %f)', (x, z) => {
    const { r0, min, max, turns } = orbit(x, z);
    expect(min / r0).toBeGreaterThan(0.98);
    expect(max / r0).toBeLessThan(1.02);
    expect(Math.abs(turns - 1)).toBeLessThan(0.02);
  });

  it('turns with the disk of a retrograde hole', () => {
    expect(Math.abs(orbit(14, 8, 0, -1).turns - 1)).toBeLessThan(0.02);
  });

  // Both bodies move: the relative orbit needs G (M + m), not G M.
  it('keeps the star that the button adds on a circle', () => {
    const { min, max, r0 } = orbit(14, 8, 0, 1, 1.5, Math.cbrt(1.5) * 1.6);
    expect(min / r0).toBeGreaterThan(0.98);
    expect(max / r0).toBeLessThan(1.02);
  });

  // The add tool throws a planet too: a tap must circle, a drag must keep the speed it set.
  it('keeps a tapped planet on a circle', () => {
    const { min, max, r0 } = orbit(14, 8, 0, 1, 0.1, 0.6, 'planet');
    expect(min / r0).toBeGreaterThan(0.98);
    expect(max / r0).toBeLessThan(1.02);
  });

  it('keeps the speed of a thrown planet and flies the drawn path', () => {
    const engine = new PhysicsEngine();
    engine.reset(5);
    const bh = hole(engine, 25, 0, 0);
    const [velX, velY, velZ] = engine.launchVelocity(14, 0, 0, 0, 0, 5, 0, 0.1);
    // A drag half as long as the distance is a circle; Paczyński-Wiita speed of the pair, apart from the engine.
    const set = Math.sqrt(engine.config.G * 25 * 14) / (14 - bh.radius) * (2 * 5 / 14) * Math.sqrt(1 + 0.1 / 25);
    expect([velX, velY]).toEqual([0, 0]);
    expect(velZ).toBeCloseTo(set, 9);
    const path = engine.predictTrajectory({ posX: 14, posY: 0, posZ: 0, velX, velY, velZ, mass: 0.1, kind: 'planet' }, 80, 0.1);
    const planet = engine.addBody({ ...bh, name: 'planet', kind: 'planet', mass: 0.1, radius: 0.6,
      posX: 14, posY: 0, posZ: 0, velX, velY, velZ })!;
    engine.initializeState();
    expect([planet.velX, planet.velY, planet.velZ]).toEqual([velX, velY, velZ]);
    for (let i = 0; i < Math.round(8 / engine.config.fixedDt); i++) engine.step(engine.config.fixedDt);
    const end = path.length - 3;
    // The preview holds the hole still; the planet moves it by m/M of its own path.
    expect(Math.hypot(planet.posX - bh.posX - path[end], planet.posZ - bh.posZ - path[end + 2])).toBeLessThan(0.3);
  });

  it('keeps a tapped second hole on a bound orbit', () => {
    // A circle: a dive would cut the disks below the innermost stable orbit (twoHoleDisks law).
    const { min, max } = orbit(20, 0, 0, 1, 5, 1, 'black_hole');
    expect(Math.abs(min / 20 - 1)).toBeLessThan(0.02);
    expect(Math.abs(max / 20 - 1)).toBeLessThan(0.02);
  });

  it('keeps the speed of a thrown second hole, also after the view re-centres', () => {
    const engine = new PhysicsEngine();
    engine.reset(5);
    const first = hole(engine, 25, 0, 0);
    const [vx, vy, vz] = engine.launchVelocity(20, 0, 0, 0, 0, 5, 5, 5);
    // The drag's unit for a hole is sqrt(G M / r), without the new mass: a design choice, times twice drag over distance.
    const set = Math.sqrt(engine.config.G * 25 / 20) * (2 * 5 / 20);
    expect([vx, vy]).toEqual([0, 0]);
    expect(vz).toBeCloseTo(set, 9);
    const thrown = engine.addBody({ ...first, name: 'second', mass: 5, posX: 20, velX: vx, velY: vy, velZ: vz })!;
    engine.recentre();
    expect(thrown.velZ - first.velZ).toBeCloseTo(set, 9);
    expect(thrown.velX - first.velX).toBeCloseTo(0, 9);
  });

  it('circles after a finger that trembles', () => {
    const { r0, min } = orbit(14, 8, 0.5);
    expect(min / r0).toBeGreaterThan(0.98);
  });
});

describe('the launch law without an engine step', () => {
  it('gives a tapped light body the circular speed of the Paczynski-Wiita potential', () => {
    const engine = new PhysicsEngine();
    engine.reset(5);
    const bh = hole(engine, 25, 0, 0);
    const r = 12;
    const v = launchVelocity(engine.bodies, engine.config, r, 0, 0, 0, 0, 0);
    expect(Math.hypot(...v)).toBeCloseTo(Math.sqrt(engine.config.G * bh.mass * r) / (r - bh.radius), 6);
  });
});
