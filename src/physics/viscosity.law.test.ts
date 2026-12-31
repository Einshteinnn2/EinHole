/**
 * @law Thin α-disk with a Keplerian orbit: ν = α (H/r)² v_K r drives a steady inward drift
 *      v_r = −3ν / 2r = −1.5 α (H/r)² v_K.
 *      Measured from the angular momentum l, as the orbit radius l²/M, over the first 4 s: later the
 *      drag leaves a small eccentricity and the drift of l falls up to 7% behind.
 * Source: https://doi.org/10.1146/annurev.aa.19.090181.001033 (Pringle 1981, accretion discs)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';
import { DISK_ASPECT } from './types.ts';

describe('disk viscosity', () => {
  it.each([0.25, 0.5])('α = %d moves a gas parcel inward at the α-disk rate', (alpha) => {
    const M = 25, start = 20, time = 4;
    const engine = new PhysicsEngine({ usePaczynskiWiita: false, viscosityAlpha: alpha });
    engine.reset(2);
    const bh = hole(engine, M, 0, 0);
    const p = engine.particles;
    p.setParticle(0, start, 0, 0, 0, 0, Math.sqrt(M / start), 6000, 1e-6);
    engine.initializeState();
    for (let i = 0; i < time / engine.config.fixedDt; i++) engine.step(engine.config.fixedDt);
    const l = (p.posX[0] - bh.posX) * (p.velZ[0] - bh.velZ) - (p.posZ[0] - bh.posZ) * (p.velX[0] - bh.velX);
    const r = l ** 2 / bh.mass;
    // dr/dt = −1.5 α (H/r)² √(M/r), solved exactly.
    const expected = (start ** 1.5 - 2.25 * alpha * DISK_ASPECT ** 2 * Math.sqrt(M) * time) ** (2 / 3);
    console.log('viscous drift: alpha', alpha, 'expected', (start - expected).toFixed(3), 'engine', (start - r).toFixed(3));
    expect(Math.abs((start - r) / (start - expected) - 1)).toBeLessThan(0.02);
  });
});
