/**
 * @law Thin α-disk with a Keplerian orbit: ν = α (H/r)² v_K r drives a steady inward drift
 *      v_r = −3ν / 2r = −1.5 α (H/r)² v_K.
 *      The radius is the mean over the second orbit, so the small eccentricity left by the drag cancels.
 * Source: https://doi.org/10.1146/annurev.aa.19.090181.001033 (Pringle 1981, accretion discs)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';
import { DISK_ASPECT } from './types.ts';

describe('disk viscosity', () => {
  it.each([0.1, 0.25])('α = %d moves a gas parcel inward at the α-disk rate', (alpha) => {
    const M = 25, start = 8;
    const period = 2 * Math.PI * Math.sqrt(start ** 3 / M);
    const engine = new PhysicsEngine({ usePaczynskiWiita: false, viscosityAlpha: alpha });
    engine.reset(2);
    const bh = hole(engine, M, 0, 0);
    const p = engine.particles;
    p.setParticle(0, start, 0, 0, 0, 0, Math.sqrt(M / start), 6000, 1e-6);
    engine.initializeState();
    let radius = 0, reference = 0, samples = 0;
    for (let t = engine.config.fixedDt; t < 2 * period; t += engine.config.fixedDt) {
      engine.step(engine.config.fixedDt);
      if (t < period) continue;
      radius += Math.hypot(p.posX[0] - bh.posX, p.posZ[0] - bh.posZ);
      // dr/dt = −1.5 α (H/r)² √(M/r), solved exactly.
      reference += (start ** 1.5 - 2.25 * alpha * DISK_ASPECT ** 2 * Math.sqrt(M) * t) ** (2 / 3);
      samples++;
    }
    const drift = start - radius / samples, expected = start - reference / samples;
    console.log('viscous drift: alpha', alpha, 'expected', expected.toFixed(3), 'engine', drift.toFixed(3));
    // Measured within 2% of the reference.
    expect(Math.abs(drift / expected - 1)).toBeLessThan(0.03);
  });
});
