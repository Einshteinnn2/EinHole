/**
 * @law Compression heats gas: for a monatomic gas T follows ρ^(2/3), and gas let go cools back.
 * Source: https://doi.org/10.1093/mnras/stv1290 (Tsukamoto et al. 2015, section 1: adiabatic gas has
 *         T ∝ ρ^(γ−1), γ = 5/3 for a monatomic gas). The 5 s cooling time is our choice.
 */
import { describe, expect, it } from 'vitest';
import { GasCollisions } from './collisions.ts';
import { ParticlePool } from './particlePool.ts';

/** A cube of gas on a fine lattice, many parcels to a cell. */
function cube(side: number) {
  const n = side ** 3, p = new ParticlePool(n);
  const place = (size: number, shift = 0) => {
    for (let i = 0; i < n; i++) {
      p.posX[i] = size * (((i % side) + 0.5) / side - 0.5) + shift;
      p.posY[i] = size * ((((i / side | 0) % side) + 0.5) / side - 0.5);
      p.posZ[i] = size * (((i / side / side | 0) + 0.5) / side - 0.5);
    }
  };
  for (let i = 0; i < n; i++) p.setParticle(i, 0, 0, 0, 0, 0, 0, 4000, 1e-4);
  const centre = (side >> 1) * (1 + side + side * side);
  return { p, place, factor: () => p.squeeze[centre] };
}

describe('compression heat', () => {
  it('eight times denser gas is four times hotter, and cools back when let go', () => {
    const { p, place, factor } = cube(40), gas = new GasCollisions(p.capacity);
    place(14.4);
    gas.compress(p, 0);
    place(7.2);
    gas.compress(p, 0);
    expect(factor()).toBeGreaterThan(3.6);
    expect(factor()).toBeLessThan(4.4);
    place(14.4);
    gas.compress(p, 0);
    expect(factor()).toBeCloseTo(1, 1);
  });

  it('gas that only moves keeps its temperature', () => {
    const { p, place, factor } = cube(40), gas = new GasCollisions(p.capacity);
    place(14.4);
    gas.compress(p, 0);
    for (let k = 1; k <= 9; k++) {
      place(14.4, k * 0.1);
      gas.compress(p, 0);
      expect(Math.abs(factor() - 1)).toBeLessThan(0.05);
    }
  });
});
