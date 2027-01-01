import { MAX_PARTICLES } from './types.ts';

export const PARTICLE_FLAG_ALIVE = 1;
export const PARTICLE_FLAG_TIDAL = 2;
export const RELEASE = 6;

/**
 * Flat Structure-of-Arrays (SoA) particle pool for zero-allocation physics ticks.
 * Supports up to MAX_PARTICLES (50,000) test particles.
 */
export class ParticlePool {
  readonly capacity: number;
  /** Number of slots actively iterated (2,000 .. 50,000) */
  count: number;
  /** Current number of alive particles */
  aliveCount = 0;

  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;

  readonly velX: Float32Array;
  readonly velY: Float32Array;
  readonly velZ: Float32Array;

  readonly accX: Float32Array;
  readonly accY: Float32Array;
  readonly accZ: Float32Array;

  /** Effective radiative temperature in Kelvin (2000 .. 25000) */
  readonly temp: Float32Array;
  /** Stripped gas, RELEASE floats a slot: place on its star in star radii (xyz),
   * that radius, its surface temperature and which body it was. */
  readonly release: Float32Array;
  /** Small test-particle mass (used for momentum conservation on BH capture) */
  readonly mass: Float32Array;
  /** Particle lifetime in simulation seconds */
  readonly age: Float32Array;
  /** Bitmask flags: bit 0 = alive, bit 1 = tidal stream */
  readonly flags: Uint8Array;

  private recycleCursor = 0;

  constructor(capacity: number = MAX_PARTICLES) {
    this.capacity = capacity;
    this.count = 0;

    this.posX = new Float32Array(capacity);
    this.posY = new Float32Array(capacity);
    this.posZ = new Float32Array(capacity);

    this.velX = new Float32Array(capacity);
    this.velY = new Float32Array(capacity);
    this.velZ = new Float32Array(capacity);

    this.accX = new Float32Array(capacity);
    this.accY = new Float32Array(capacity);
    this.accZ = new Float32Array(capacity);

    this.temp = new Float32Array(capacity);
    this.release = new Float32Array(RELEASE * capacity);
    this.mass = new Float32Array(capacity);
    this.age = new Float32Array(capacity);
    this.flags = new Uint8Array(capacity);
  }

  clear(): void {
    this.flags.fill(0);
    this.count = 0;
    this.aliveCount = 0;
    this.recycleCursor = 0;
  }

  setParticle(
    index: number,
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    temp: number,
    mass: number,
    flags: number = PARTICLE_FLAG_ALIVE
  ): void {
    const wasAlive = (this.flags[index] & PARTICLE_FLAG_ALIVE) !== 0;
    const isAlive = (flags & PARTICLE_FLAG_ALIVE) !== 0;

    this.release.fill(0, RELEASE * index, RELEASE * (index + 1));
    this.posX[index] = px;
    this.posY[index] = py;
    this.posZ[index] = pz;

    this.velX[index] = vx;
    this.velY[index] = vy;
    this.velZ[index] = vz;

    this.accX[index] = 0;
    this.accY[index] = 0;
    this.accZ[index] = 0;

    this.temp[index] = temp;
    this.mass[index] = mass;
    this.age[index] = 0;
    this.flags[index] = flags;

    if (index >= this.count) {
      this.count = index + 1;
    }
    if (!wasAlive && isAlive) {
      this.aliveCount++;
    } else if (wasAlive && !isAlive) {
      this.aliveCount--;
    }
  }

  kill(index: number): void {
    if ((this.flags[index] & PARTICLE_FLAG_ALIVE) !== 0) {
      this.flags[index] = 0;
      this.aliveCount--;
    }
  }

  /**
   * Allocates a dead slot (or overwrites oldest slot if pool is full) without heap allocation.
   */
  acquireSlot(maxSlots: number): number {
    const limit = Math.min(maxSlots, this.capacity);
    if (this.count < limit) {
      return this.count++;
    }
    // Search for a dead slot starting from recycleCursor
    const flags = this.flags;
    for (let k = 0; k < 64; k++) {
      const idx = (this.recycleCursor + k) % limit;
      if ((flags[idx] & PARTICLE_FLAG_ALIVE) === 0) {
        this.recycleCursor = (idx + 1) % limit;
        return idx;
      }
    }
    const idx = this.recycleCursor % limit;
    this.recycleCursor = (idx + 1) % limit;
    return idx;
  }
}
