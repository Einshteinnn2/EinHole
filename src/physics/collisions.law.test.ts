/**
 * @law Viscous collisions in gas: momentum and angular momentum stay, energy of relative motion
 *      becomes heat and is not created.
 * Source: https://doi.org/10.1093/mnras/168.3.603 (Lynden-Bell & Pringle 1974)
 */
import { describe, expect, it } from 'vitest';
import { GasCollisions } from './collisions.ts';
import { createSeededRng } from './engine.ts';
import { ParticlePool } from './particlePool.ts';

describe('gas collisions', () => {
  it('two crossing streams end as one flow with the same momentum', () => {
    const p = new ParticlePool(64), rng = createSeededRng(11), n = 40;
    for (let i = 0; i < n; i++) {
      p.setParticle(i, 0.1 + 0.6 * rng(), 0.1 + 0.6 * rng(), 0.1 + 0.6 * rng(), i < n / 2 ? 3 : -1, 0, 0, 4000, 1e-4);
    }
    const sum = (f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i)).reduce((a, b) => a + b, 0);
    const momentum = () => sum((i) => p.velX[i]) / n;
    const energy = () => sum((i) => p.velX[i] ** 2 + p.velY[i] ** 2 + p.velZ[i] ** 2) / n;
    const spin = () => sum((i) => p.posY[i] * p.velZ[i] - p.posZ[i] * p.velY[i]);
    const before = { momentum: momentum(), energy: energy(), spin: spin() };
    new GasCollisions(64).apply(p, 1);
    // Perfectly inelastic limit: the common velocity is (3 − 1) / 2 = 1, energy falls from 5 to about 1.
    expect(momentum()).toBeCloseTo(before.momentum, 5);
    expect(spin()).toBeCloseTo(before.spin, 5);
    expect(energy()).toBeLessThan(0.5 * before.energy);
    expect(energy()).toBeGreaterThanOrEqual(before.momentum ** 2 - 1e-6);
  });
});
