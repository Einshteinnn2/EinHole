import { DENSITY_CELL } from '../physics/collisions.ts';
import { PARTICLE_FLAG_TIDAL, type ParticlePool } from '../physics/particlePool.ts';

/**
 * The mass that makes the drawn column of a torn parcel. The gas leaves its body at one
 * density, which the engine reads off its grid (donorDensity); as the stream spreads,
 * h ~ (m / rho)^(1/3) grows and the column rho h falls as rho^(2/3)
 * (debrisColumn.law.test.ts). Compressed gas gets a thicker column; the light stays bounded
 * by the source function in the shader. The sprite keeps its size. Only torn gas that has a donor:
 * the grid cannot resolve the nozzle of a lobe stream.
 */
export class TornColumn {
  /** Last measured share of the full column, for the moments the grid has no density. */
  private readonly share: Float32Array;

  constructor(capacity: number) {
    this.share = new Float32Array(capacity).fill(1);
  }

  mass(p: ParticlePool, i: number, donors: ReadonlyMap<number, number>): number {
    const mass = p.mass[i]!;
    const start = p.flags[i]! & PARTICLE_FLAG_TIDAL && p.donor[i] !== 0 ? donors.get(p.donor[i]!) : undefined;
    // A slot with other gas, or a parcel born this second, starts whole.
    if (!start || p.age[i]! < 1) this.share[i] = 1;
    // The grid holds mass per cell.
    const rho = p.density[i]! / DENSITY_CELL ** 3;
    if (start && rho > 0) this.share[i] = Math.cbrt(rho / start) ** 2;
    return mass * this.share[i]!;
  }
}
