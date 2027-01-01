/**
 * @law Two stars that touch at a low speed merge. The merger sheds the mass share of the SPH fit,
 *      and the remnant plus the shed gas keep the momentum of the pair. A fast pass does not merge.
 * Source: https://doi.org/10.1086/172946 (Lai, Rasio & Shapiro 1993: slow contact ends in a merger)
 * Source: https://doi.org/10.1086/339060 (Lombardi et al. 2002: mass loss fit,
 *         eq. 1; its SPH run of two equal n = 3 polytropes head-on lost 6.4 %)
 * Reference: radii of 50 % and 86 % of the mass of an n = 3 polytrope, 0.2833 R and 0.4652 R,
 *      from the Lane-Emden equation solved apart from the engine.
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { PARTICLE_FLAG_ALIVE } from './particlePool.ts';

const R = 1.83, M = 1.5;

function pair(speed: number, offset: number) {
  const e = new PhysicsEngine();
  e.reset();
  for (const s of [-1, 1]) {
    e.addBody({
      name: `star ${s}`, kind: 'star', mass: M, radius: R, posX: 5 * s, posY: 0, posZ: (offset / 2) * s,
      velX: -speed * s, velY: 0, velZ: 0.1, colorTemp: 7000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0,
      diskInnerMul: 2, diskOuterMul: 4, spin: 0,
    });
  }
  e.initializeState();
  for (let i = 0; i < 60 * 60; i++) e.step(1 / 60);
  const stars = e.bodies.filter((b) => b.active);
  const p = e.particles;
  let gas = 0, pz = stars.reduce((sum, b) => sum + b.mass * b.velZ, 0), mass = stars.reduce((sum, b) => sum + b.mass, 0);
  for (let i = 0; i < p.count; i++) {
    if (!(p.flags[i] & PARTICLE_FLAG_ALIVE)) continue;
    gas += p.mass[i];
    pz += p.mass[i] * p.velZ[i];
  }
  mass += gas;
  return { stars, gas, mass, pz };
}

describe('Star collision', () => {
  it('merges a slow head-on pair and sheds the published share', () => {
    const { stars, gas, mass } = pair(0.05, 0);
    expect(stars).toHaveLength(1);
    // Equal stars: q/(1+q)^2 = 1/4. Periastron is zero head-on.
    const loss = 0.157 * 0.25 * (0.4652 / 0.2833);
    expect(gas / (2 * M)).toBeGreaterThan(0.8 * loss);
    expect(gas / (2 * M)).toBeLessThan(1.1 * loss);
    expect(mass).toBeCloseTo(2 * M, 3);
  });

  it('keeps the momentum of the pair in the remnant and the shed gas', () => {
    const { pz } = pair(0.05, 0);
    expect(pz).toBeCloseTo(2 * M * 0.1, 2);
  });

  it('lets a fast pair go through', () => {
    const { stars, gas } = pair(3, 2);
    expect(stars).toHaveLength(2);
    expect(gas).toBe(0);
  });
});
