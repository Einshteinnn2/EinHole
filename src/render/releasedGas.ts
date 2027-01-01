import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL, RELEASE, type ParticlePool } from '../physics/particlePool.ts';

interface Cloud {
  n: number; x: number; y: number; z: number; square: number; start: number; heat: number;
  radius: number; temp: number;
}

// One key for a release: the body and the moment (ages stay far below 1e6).
const releaseKey = (p: ParticlePool, i: number) => p.release[RELEASE * i + 5] * 1e6 + p.age[i];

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
  measure(p: ParticlePool): Readonly<Cloud> | null {
    this.clouds.clear();
    for (let i = 0; i < p.count; i++) {
      const radius = p.release[RELEASE * i + 3];
      if ((p.flags[i] & PARTICLE_FLAG_ALIVE) === 0 || (p.flags[i] & PARTICLE_FLAG_TIDAL) === 0 || radius <= 0) continue;
      const key = releaseKey(p, i);
      let c = this.clouds.get(key);
      if (!c) {
        const temp = p.release[RELEASE * i + 4];
        this.clouds.set(key, (c = { n: 0, x: 0, y: 0, z: 0, square: 0, start: 0, heat: 0, radius, temp }));
      }
      const x = p.posX[i], y = p.posY[i], z = p.posZ[i];
      c.n++; c.x += x; c.y += y; c.z += z; c.square += x * x + y * y + z * z;
      c.start += radius ** 2 * (p.release[RELEASE * i] ** 2 + p.release[RELEASE * i + 1] ** 2 + p.release[RELEASE * i + 2] ** 2);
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

  heat(p: ParticlePool, i: number): number {
    return this.clouds.get(releaseKey(p, i))?.heat ?? 0;
  }
}
