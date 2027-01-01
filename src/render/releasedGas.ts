import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL, type ParticlePool } from '../physics/particlePool.ts';

interface Cloud { n: number; x: number; y: number; z: number; square: number; start: number; heat: number }

/**
 * How far each release of stripped gas has expanded. Parcels released together
 * share an age. Their rms spread about their centre against the spread they had
 * on the star is the linear expansion λ. An ideal monatomic gas expanding
 * adiabatically has T ∝ ρ^(2/3) ∝ λ⁻² (Kasen & Ramirez-Ruiz 2010, arXiv:0911.5358),
 * which is how much of the surface look is left. λ here is the rms radius, not the
 * paper's geometric mean of the three axes: equal only for even expansion.
 */
export class ReleasedGas {
  private readonly clouds = new Map<number, Cloud>();

  /** Returns the largest release, or null when no stripped gas is left. */
  measure(p: ParticlePool): { x: number; y: number; z: number; heat: number } | null {
    this.clouds.clear();
    for (let i = 0; i < p.count; i++) {
      const radius = p.release[4 * i + 3];
      if ((p.flags[i] & PARTICLE_FLAG_ALIVE) === 0 || (p.flags[i] & PARTICLE_FLAG_TIDAL) === 0 || radius <= 0) continue;
      let c = this.clouds.get(p.age[i]);
      if (!c) this.clouds.set(p.age[i], (c = { n: 0, x: 0, y: 0, z: 0, square: 0, start: 0, heat: 0 }));
      const x = p.posX[i], y = p.posY[i], z = p.posZ[i];
      c.n++; c.x += x; c.y += y; c.z += z; c.square += x * x + y * y + z * z;
      c.start += radius ** 2 * (p.release[4 * i] ** 2 + p.release[4 * i + 1] ** 2 + p.release[4 * i + 2] ** 2);
    }
    let largest: Cloud | null = null;
    for (const c of this.clouds.values()) {
      c.x /= c.n; c.y /= c.n; c.z /= c.n;
      const spread = c.square / c.n - (c.x * c.x + c.y * c.y + c.z * c.z);
      // A lone parcel has no size to measure: draw it as ordinary debris.
      c.heat = c.n > 1 && spread > 0 ? Math.min(1, c.start / c.n / spread) : 0;
      if (!largest || c.n > largest.n) largest = c;
    }
    return largest;
  }

  heat(age: number): number {
    return this.clouds.get(age)?.heat ?? 0;
  }
}
