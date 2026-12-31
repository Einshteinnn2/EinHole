/**
 * @law Paczynski-Wiita gas, a = GM / (r − rs)²: circular orbits are stable only outside 3 rs.
 *      The engine holds the force constant inside 3 rs, a deliberate simplification: the exact
 *      plunge passes the speed of light. So a parcel started at 2.5 or 2.9 rs near the
 *      Paczynski-Wiita circular speed moves outward instead of falling in. Starts at 5 and 6 rs
 *      agree; a start at 4 rs dips inside 3 rs and differs.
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
  let low = q, high = q;
  for (let t = 0; t < 40; t += engine.config.fixedDt) {
    engine.step(engine.config.fixedDt);
    if (!(p.flags[0] & 1)) return { low: 1.05, high };
    const r = Math.hypot(p.posX[0] - bh.posX, p.posZ[0] - bh.posZ) / RS;
    low = Math.min(low, r); high = Math.max(high, r);
  }
  return { low, high };
}

const run = (q: number) => {
  const expected = reference(q), { low: actual, high } = simulated(q);
  console.log('start', q, 'rs: closest approach, reference', expected.toFixed(3), 'engine', actual.toFixed(3), 'farthest', high.toFixed(3));
  return { expected, actual, high };
};

describe('innermost stable orbit', () => {
  it.each([5, 6])('a parcel nudged at %d rs orbits as the reference says', (q) => {
    const { expected, actual } = run(q);
    expect(Math.abs(actual / expected - 1)).toBeLessThan(0.02);
  }, 60_000);

  // The known gap, pinned: [start, exact closest, engine closest, engine farthest] in rs.
  it.each([[2.5, 1.05, 2.5, 7.907], [2.9, 1.05, 2.9, 3.03], [4, 2.761, 2.939, 4]])('nudged at %d rs: known gap', (q, exact, held, far) => {
    const { expected, actual, high } = run(q);
    expect(Math.abs(high / far - 1)).toBeLessThan(0.02);
    expect(Math.abs(expected / exact - 1)).toBeLessThan(0.02);
    expect(Math.abs(actual / held - 1)).toBeLessThan(0.02);
  }, 60_000);
});
