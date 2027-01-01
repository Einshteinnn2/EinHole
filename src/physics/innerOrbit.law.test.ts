/**
 * @law Paczynski-Wiita gas, a = GM / (r − rs)²: circular orbits are stable only outside 3 rs, and
 *      an orbit that reaches the marginally bound radius 2 rs is lost to the hole. The engine
 *      swallows gas there, where the circular speed of this potential reaches c.
 *      Reference: an independent fixed-step integrator, checked against SciPy DOP853
 *      (capture of the 2.5 rs and 2.9 rs starts at 3.521 s and 6.054 s).
 * Source: https://arxiv.org/abs/0904.0913 (Abramowicz 2009: r_ms = 3 rs, r_mb = 2 rs)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';

const MASS = 25, RS = 2; // G = 1, c = 5

/** Initial radius and speed at q rs: 2% below the Paczynski-Wiita circular speed. */
const start = (q: number) => ({ r: q * RS, v: (0.98 * Math.sqrt(MASS * q * RS)) / (q * RS - RS) });

function reference(q: number) {
  let x = start(q).r, z = 0, vx = 0, vz = start(q).v, low = q, t = 0;
  const dt = 1e-4;
  for (; t < 40 && low > 2; t += dt) {
    for (const half of [true, false]) {
      const r = Math.hypot(x, z), k = (dt / 2) * (MASS / (r * (r - RS) ** 2));
      vx -= k * x; vz -= k * z;
      if (half) { x += dt * vx; z += dt * vz; }
    }
    low = Math.min(low, Math.hypot(x, z) / RS);
  }
  return { low: Math.max(low, 2), captured: low <= 2 ? t : null };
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
    if (!(p.flags[0] & 1)) return { low: 2, captured: t + engine.config.fixedDt };
    low = Math.min(low, Math.hypot(p.posX[0] - bh.posX, p.posZ[0] - bh.posZ) / RS);
  }
  return { low, captured: null };
}

describe('innermost stable orbit', () => {
  it.each([2.5, 2.9, 4, 5, 6])('a parcel nudged at %d rs moves as the reference says', (q) => {
    const expected = reference(q), actual = simulated(q);
    console.log('start', q, 'rs: reference', expected, 'engine', actual);
    expect(Math.abs(actual.low / expected.low - 1)).toBeLessThan(0.02);
    expect(actual.captured === null).toBe(expected.captured === null);
    if (expected.captured !== null) expect(Math.abs(actual.captured! / expected.captured - 1)).toBeLessThan(0.02);
  }, 60_000);
});
