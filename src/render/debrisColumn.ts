import { DENSITY_CELL } from '../physics/collisions.ts';
import { PARTICLE_FLAG_TIDAL, type ParticlePool } from '../physics/particlePool.ts';

export function meanDensity(star: { mass: number; radius: number }): number {
  return star.mass / (4 / 3 * Math.PI * star.radius ** 3);
}

/**
 * The mass that makes the drawn column of a torn parcel. The gas leaves at its star's density;
 * as the stream spreads, h ~ (m / rho)^(1/3) grows and the column rho h falls as rho^(2/3)
 * (debrisColumn.law.test.ts). The sprite keeps its size. Only gas torn off a star (it has a
 * donor): the grid cannot resolve the nozzle of a lobe stream.
 */
export class TornColumn {
  /** Last measured share of the full column, for the moments the grid has no density. */
  private readonly share: Float32Array;

  constructor(capacity: number) {
    this.share = new Float32Array(capacity).fill(1);
  }

  mass(p: ParticlePool, i: number, stars: ReadonlyMap<number, { density: number }>): number {
    const mass = p.mass[i]!;
    const star = p.flags[i]! & PARTICLE_FLAG_TIDAL && p.donor[i] !== 0 ? stars.get(p.donor[i]!) : undefined;
    // A slot with other gas, or a parcel born this second, starts whole.
    if (!star || p.age[i]! < 1) this.share[i] = 1;
    // The grid holds mass per cell.
    const rho = p.density[i]! / DENSITY_CELL ** 3;
    if (star && rho > 0) this.share[i] = Math.min(1, Math.cbrt(rho / star.density)) ** 2;
    return mass * this.share[i]!;
  }
}
