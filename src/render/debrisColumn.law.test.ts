/**
 * @law Torn gas that spreads gets optically thin: tau = kappa * Sigma, and the column of a
 *      parcel's gas is Sigma = rho h with h ~ (m / rho)^(1/3), so Sigma ~ rho^(2/3). The gas
 *      leaves its star at the star's density; a ball of it that grows k times in size has
 *      1/k^2 of the column.
 * Source: https://doi.org/10.1002/9783527618170 (Rybicki & Lightman 1979, sec. 1.4)
 * Source: https://arxiv.org/abs/0709.0832 (Price 2007, smoothing length h ~ (m / rho)^(1/nu))
 */
import { describe, expect, it } from 'vitest';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL, ParticlePool } from '../physics/particlePool.ts';
import { GasCollisions } from '../physics/collisions.ts';
import { meanDensity, TornColumn } from './debrisColumn.ts';

const star = { mass: 0.55, radius: 1.8 };
const stars = new Map([[3, { density: meanDensity(star) }]]);

/** The density grid holds mass per cell of edge 0.9. */
const PER_CELL = 0.9 ** 3;
function torn(rho: number) {
  const p = new ParticlePool(1);
  p.flags[0] = PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL;
  p.mass[0] = 2e-4;
  p.donor[0] = 3;
  p.density[0] = rho < 0 ? rho : rho * PER_CELL;
  p.age[0] = 30;
  return p;
}
const drawn = (p: ParticlePool, column = new TornColumn(p.capacity)) => column.mass(p, 0, stars) / p.mass[0]!;

describe('column of torn gas', () => {
  it('takes the mean density of the star that the gas left', () => {
    expect(meanDensity(star)).toBeCloseTo(0.55 / (4 / 3 * Math.PI * 1.8 ** 3), 9);
  });

  it.each([2, 3, 6])('falls as 1/k^2 when the gas has grown %i times', (k) => {
    expect(drawn(torn(meanDensity(star) / k ** 3))).toBeCloseTo(1 / k ** 2, 4);
  });

  it('keeps a fresh ball of star gas whole as the engine itself measures its density', () => {
    const n = 4000, p = new ParticlePool(n), column = new TornColumn(n);
    let seed = 1;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < n; i++) {
      const r = star.radius * Math.cbrt(random()), z = 2 * random() - 1, a = 2 * Math.PI * random();
      const s = r * Math.sqrt(1 - z * z);
      p.setParticle(i, s * Math.cos(a), s * Math.sin(a), r * z, 0, 0, 0, 3800, star.mass / n, PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL);
      p.donor[i] = 3;
    }
    p.count = n;
    new GasCollisions(n).compress(p, 0.01, [], 1);
    const inner: number[] = [];
    for (let i = 0; i < n; i++) {
      if (Math.hypot(p.posX[i]!, p.posY[i]!, p.posZ[i]!) < star.radius / 3) inner.push(column.mass(p, i, stars) / p.mass[i]!);
    }
    expect(Math.min(...inner)).toBeGreaterThan(0.9);
  });

  it('keeps the last column while the grid has no density, and starts a newborn parcel whole', () => {
    const p = torn(meanDensity(star) / 27), column = new TornColumn(1);
    expect(drawn(p, column)).toBeCloseTo(1 / 9, 4);
    p.density[0] = -1; // merged, or a slider moved while paused
    expect(drawn(p, column)).toBeCloseTo(1 / 9, 4);
    p.age[0] = 0;
    expect(drawn(p, column)).toBe(1);
  });

  it('keeps gas whole at the star density or above, and before the grid knows it', () => {
    for (const rho of [-1, meanDensity(star), 3 * meanDensity(star)]) expect(drawn(torn(rho))).toBeCloseTo(1, 6);
  });

  it.each(['disk gas', 'a Roche-lobe stream'])('does not change %s, which no body tore off', (gas) => {
    const p = torn(meanDensity(star) / 1000);
    // The engine gives the stream from the inner Lagrange point no donor (engine.ts).
    if (gas === 'disk gas') p.flags[0] = PARTICLE_FLAG_ALIVE;
    else p.donor[0] = 0;
    expect(drawn(p)).toBe(1);
  });
});
