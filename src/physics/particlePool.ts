import { MAX_PARTICLES } from './types.ts';

export const PARTICLE_FLAG_ALIVE = 1;
export const PARTICLE_FLAG_TIDAL = 2;
/** Without ALIVE: a parcel that the graphics card carries; the engine keeps its slot and does not step it. */
export const PARTICLE_FLAG_ASLEEP = 4;

/**
 * Flat Structure-of-Arrays (SoA) particle pool for zero-allocation physics ticks.
 * Supports up to MAX_PARTICLES (50,000) test particles.
 */
/** Donor mark of test gas: it is pulled, and it pulls nothing back. */
export const SUPPLIED_GAS = -1;
/** `donor` of the gas a star merger throws off: a sparse sample of a shell, drawn thinner. */
export const MERGER_EJECTA = -2;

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
  /** Gas density at the parcel at the last gas step; −1 until it is in the density grid. */
  readonly density: Float32Array;
  /** Temperature factor from the parcel's own compression history. */
  readonly compression: Float32Array;
  /** The factor to show: above 1 squeezed, below 1 expanded; the mean of the gas around. */
  readonly squeeze: Float32Array;
  /** Small test-particle mass (used for momentum conservation on BH capture) */
  readonly mass: Float32Array;
  /** Particle lifetime in simulation seconds */
  readonly age: Float32Array;
  /** Bitmask flags: bit 0 = alive, bit 1 = tidal stream */
  readonly flags: Uint8Array;

  /** Id of the star a tidal parcel left; only that star no longer pulls it. */
  readonly donor: Int32Array;

  private recycleCursor = 0;
  /** No dead slot lies below this index. */
  private firstDead = 0;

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
    this.mass = new Float32Array(capacity);
    this.density = new Float32Array(capacity);
    this.compression = new Float32Array(capacity);
    this.squeeze = new Float32Array(capacity);
    this.age = new Float32Array(capacity);
    this.flags = new Uint8Array(capacity);
    this.donor = new Int32Array(capacity);
  }

  clear(): void {
    this.flags.fill(0);
    this.count = 0;
    this.aliveCount = 0;
    this.recycleCursor = 0;
    this.firstDead = 0;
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
    const wasAlive = this.flags[index] !== 0;
    const isAlive = flags !== 0;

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
    this.density[index] = -1;
    this.compression[index] = 1;
    this.squeeze[index] = 1;
    this.donor[index] = 0;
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
      if (index < this.firstDead) this.firstDead = index;
      // Physics and drawing walk `count` slots: leave no dead tail.
      while (this.count > 0 && !this.flags[this.count - 1]) this.count--;
    }
  }

  /**
   * The lowest dead slot, else a new one, else (pool full) the oldest. No heap allocation.
   */
  acquireSlot(maxSlots: number): number {
    const limit = Math.min(maxSlots, this.capacity);
    const flags = this.flags;
    const used = Math.min(this.count, limit);
    for (let i = this.firstDead; i < used; i++) {
      if (!flags[i]) {
        this.firstDead = i + 1;
        return i;
      }
    }
    if (this.count < limit) {
      this.firstDead = this.count + 1;
      return this.count++;
    }
    this.firstDead = used;
    const idx = this.recycleCursor % limit;
    this.recycleCursor = (idx + 1) % limit;
    return idx;
  }
}
