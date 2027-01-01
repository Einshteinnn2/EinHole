/**
 * @law A body at rest in angular momentum falls; a circular orbit needs
 *      Omega^2 = G M / (r (r - rs)^2) in the Paczynski-Wiita potential.
 *      A tap places a star or planet with no drag: it must circle, not fall.
 * Source: https://arxiv.org/abs/0904.0913 (Abramowicz 2009, The Paczynski-Wiita potential)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';

/** Places a light body as a tap does, then follows it for one reference period. */
function orbit(x: number, z: number, drag = 0, spinSign = 1, mass = 1e-3, radius = 0.05, button = false) {
  const engine = new PhysicsEngine();
  engine.reset(5);
  const bh = hole(engine, 25, 0, 0);
  bh.spin = spinSign * Math.abs(bh.spin);
  const [velX, velY, velZ] = engine.launchVelocity(x, 0, z, drag, 0, 0, 0, button ? { mass, radius } : undefined);
  const star = engine.addBody({ ...bh, name: 'star', kind: 'star', mass, radius,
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

  // A circle does not count the new mass, so the speed is short by sqrt(1 + m/M):
  // the button's star (1.5 against 25) gets a slightly eccentric bound orbit. Nearer
  // than 5 tidal radii (23.4) it falls in to be torn apart (tappedStar.law.test.ts).
  it('keeps the star that the button adds far from the hole in orbit', () => {
    const { r0, min, turns } = orbit(28, 8, 0, 1, 1.5, Math.cbrt(1.5) * 1.6, true);
    expect(min / r0).toBeGreaterThan(0.8);
    expect(turns).toBeGreaterThan(0.9);
  });

  it('circles after a finger that trembles', () => {
    const { r0, min } = orbit(14, 8, 0.5);
    expect(min / r0).toBeGreaterThan(0.98);
  });
});
