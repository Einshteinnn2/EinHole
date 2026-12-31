/**
 * @law Paczynski-Wiita gas, a = GM / (r − rs)²: circular orbits are stable only outside 3 rs.
 *      A parcel nudged inward inside that radius falls into the hole; outside it, it keeps orbiting.
 *      The marginally bound orbit is 2 rs: a parcel falling from afar with zero energy and angular
 *      momentum below 2 rs c reaches it, above it turns back outside. The engine takes a parcel there;
 *      the reference of the orbit test integrates the fall on to 1.05 rs.
 * Source: https://arxiv.org/abs/0904.0913 (Abramowicz 2009 on the Paczynski-Wiita potential)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';

const MASS = 25, RS = 2; // G = 1, c = 5

/** Initial radius and speed at q rs: 2% below the Paczynski-Wiita circular speed. */
const start = (q: number) => ({ r: q * RS, v: (0.98 * Math.sqrt(MASS * q * RS)) / (q * RS - RS) });

/** Independent integrator: fixed tiny step, the unmodified potential, capture at 1.05 rs. */
function reference(q: number) {
  let x = start(q).r, z = 0, vx = 0, vz = start(q).v, low = q;
  const dt = 1e-4;
  for (let t = 0; t < 40 && low > 1.05; t += dt) {
    for (const half of [true, false]) {
      const r = Math.hypot(x, z), k = (dt / 2) * (MASS / (r * (r - RS) ** 2));
      vx -= k * x; vz -= k * z;
      if (half) { x += dt * vx; z += dt * vz; }
    }
    low = Math.min(low, Math.hypot(x, z) / RS);
  }
  return Math.max(low, 1.05);
}

function simulated(q: number) {
  const engine = new PhysicsEngine();
  engine.reset(1);
  const bh = hole(engine, MASS, 0, 0);
  const p = engine.particles;
  p.setParticle(0, start(q).r, 0, 0, 0, 0, start(q).v, 6000, 0);
  engine.initializeState();
  let low = q;
  for (let t = 0; t < 40; t += engine.config.fixedDt) {
    engine.step(engine.config.fixedDt);
    if (!(p.flags[0] & 1)) return 1.05;
    const r = Math.hypot(p.posX[0] - bh.posX, p.posZ[0] - bh.posZ) / RS;
    low = Math.min(low, r);
  }
  return low;
}

describe('innermost stable orbit', () => {
  it.each([2.5, 2.9, 4, 5, 6])('a parcel nudged at %d rs comes as close as the reference', (q) => {
    const expected = reference(q), actual = simulated(q);
    console.log('start', q, 'rs: closest approach, reference', expected.toFixed(3), 'engine', actual.toFixed(3));
    expect(Math.abs(actual / expected - 1)).toBeLessThan(0.02);
  }, 60_000);
});

describe('marginally bound orbit', () => {
  // Zero energy, angular momentum in units of 2 rs c. Turning point from L^2 / 2r^2 = GM / (r - rs).
  const fall = (l: number) => {
    const engine = new PhysicsEngine();
    engine.reset(1);
    const bh = hole(engine, MASS, 0, 0);
    const p = engine.particles;
    const r0 = 8 * RS, momentum = l * 2 * RS * engine.config.c, vt = momentum / r0;
    p.setParticle(0, r0, 0, 0, -Math.sqrt((2 * MASS) / (r0 - RS) - vt * vt), 0, vt, 6000, 0);
    engine.initializeState();
    let low = r0 / RS;
    for (let t = 0; t < 10 && p.flags[0] & 1; t += engine.config.fixedDt) {
      low = Math.min(low, Math.hypot(p.posX[0] - bh.posX, p.posZ[0] - bh.posZ) / RS);
      engine.step(engine.config.fixedDt);
    }
    return { low, alive: !!(p.flags[0] & 1) };
  };

  it('captures a parcel below it and returns one above it', () => {
    const below = fall(0.95), above = fall(1.05);
    const b = (1.05 * 2 * RS * 5) ** 2 / (2 * MASS);
    const turn = (b + Math.sqrt(b * b - 4 * b * RS)) / 2 / RS;
    console.log('below: captured at', below.low.toFixed(3), 'rs; above: turns at', above.low.toFixed(3), 'rs, reference', turn.toFixed(3));
    expect(below.alive).toBe(false);
    expect(below.low).toBeGreaterThan(2);
    expect(below.low).toBeLessThan(2.1);
    expect(above.alive).toBe(true);
    expect(Math.abs(above.low / turn - 1)).toBeLessThan(0.02);
  });
});
