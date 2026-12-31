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
      p.setParticle(i, 0.1 + 0.6 * rng(), 0.1 + 0.6 * rng(), 0.1 + 0.6 * rng(), i < n / 2 ? 3 : -1, i < n / 2 ? 1 : 0, i < n / 2 ? 0 : 2, 4000, 1e-4);
    }
    const sum = (f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i)).reduce((a, b) => a + b, 0);
    const x = [p.posX, p.posY, p.posZ], v = [p.velX, p.velY, p.velZ];
    const momentum = () => v.map((c) => sum((i) => c[i]) / n);
    const energy = () => sum((i) => p.velX[i] ** 2 + p.velY[i] ** 2 + p.velZ[i] ** 2) / n;
    const spin = () => [0, 1, 2].map((a) => {
      const b = (a + 1) % 3, c = (a + 2) % 3;
      return sum((i) => x[b][i] * v[c][i] - x[c][i] * v[b][i]);
    });
    const temperature = () => sum((i) => p.temp[i]) / n;
    const before = { momentum: momentum(), energy: energy(), spin: spin(), temperature: temperature() };
    new GasCollisions(64).apply(p, 1);
    for (const a of [0, 1, 2]) {
      expect(momentum()[a]).toBeCloseTo(before.momentum[a], 5);
      expect(spin()[a]).toBeCloseTo(before.spin[a], 4);
    }
    // Perfectly inelastic limit: every parcel moves with the mean velocity, so only that energy can stay.
    const mean = before.momentum.reduce((acc, m) => acc + m ** 2, 0);
    expect(energy()).toBeLessThan(mean + 0.2 * (before.energy - mean));
    expect(energy()).toBeGreaterThanOrEqual(mean - 1e-6);
    expect(temperature()).toBeGreaterThan(before.temperature);
  });
});
