import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL, type ParticlePool } from './particlePool.ts';

/** Edge of one collision cell in scene units. */
const CELL = 0.9;
const SLOTS = 1 << 17;
/** Edge of a density cell: wide enough that shear alone changes the estimate little. */
export const DENSITY_CELL = 0.9;
/** Kelvin gained per (scene unit / second)² of random motion turned into heat. */
const HEAT = 1400;
const MAX_TEMP = 22000;
/** A linear flow needs more parcels than it has free terms. */
const MIN_PARCELS = 6;
const STRIDE = 22;
/** Mean of a parcel's own cloud-in-cell weight squared over all places in a cell: (2/3)³. */
const SELF = 8 / 27;
/** γ − 1 of a monatomic gas. */
const ADIABAT = 2 / 3;
/** Seconds in which squeezed gas radiates the extra heat away, far from any body. */
const COOLING = 5;
/**
 * Near a body the cooling time is BETA / Ω: the 1/Ω form is Gammie's (2001). The small value is
 * our numerical choice, far below the studied β: shear renews the estimate's noise in that time.
 */
const BETA = 0.035;

/** The part of a body that sets the orbital frequency around it. */
export interface Attractor { posX: number; posY: number; posZ: number; mass: number; radius: number; active: boolean }

/** Numbers the grid points it is asked about from 0: an open hash on three integers. */
class KeyTable {
  size = 0;
  private slot = new Int32Array(0);
  private key = new Int32Array(0);
  private used = new Int32Array(0);

  /** Room for `count` keys. The table stays at most half full. */
  grow(count: number): void {
    const slots = 2 ** Math.ceil(Math.log2(2 * count));
    this.slot = new Int32Array(slots).fill(-1);
    this.key = new Int32Array(3 * count);
    this.used = new Int32Array(count);
    this.size = 0;
  }

  index(x: number, y: number, z: number): number {
    const { slot, key } = this;
    const mask = slot.length - 1;
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;
    let n = slot[h];
    while (n >= 0 && (key[3 * n] !== x || key[3 * n + 1] !== y || key[3 * n + 2] !== z)) {
      h = (h + 1) & mask;
      n = slot[h];
    }
    if (n >= 0) return n;
    n = this.size++;
    slot[h] = n;
    this.used[n] = h;
    key[3 * n] = x;
    key[3 * n + 1] = y;
    key[3 * n + 2] = z;
    return n;
  }

  clear(): void {
    for (let n = 0; n < this.size; n++) this.slot[this.used[n]] = -1;
    this.size = 0;
  }
}

/**
 * Sticky particles (after Lin & Pringle 1976, a forerunner of SPH). Parcels
 * that share a cell collide: each moves toward the smooth linear flow of its
 * cell, so orbital shear and tidal stretching stay and only crossing motion is
 * lost. A least-squares fit keeps momentum and angular momentum. The lost
 * motion turns into heat, so crossing streams flash and then cool.
 */
export class GasCollisions {
  private readonly slot = new Int32Array(SLOTS).fill(-1);
  private readonly used: Int32Array;
  private readonly cellOf: Int32Array;
  private readonly keys: Int32Array;
  private readonly sum: Float64Array; // per cell: STRIDE accumulators
  private readonly count: Int32Array;

  constructor(capacity: number) {
    this.used = new Int32Array(capacity);
    this.cellOf = new Int32Array(capacity);
    this.keys = new Int32Array(3 * capacity);
    this.sum = new Float64Array(STRIDE * capacity);
    this.count = new Int32Array(capacity);
  }

  /**
   * The density grid of `compress`: mass at the nodes around the gas. Parcels in
   * one cube share its 8 nodes, so the nodes are looked up once for each cube.
   */
  private readonly cubes = new KeyTable();
  private readonly nodes = new KeyTable();
  private cubeNode = new Int32Array(0);
  private nodeMass = new Float64Array(0);
  private nodeHeat = new Float64Array(0);
  private cubeOfParcel = new Int32Array(0);
  private weight = new Float64Array(0);

  /**
   * Compression work: a parcel's temperature factor follows (ρ/ρ_before)^(γ−1),
   * so squeezed gas heats and the same gas let go cools back. Density is the
   * cloud-in-cell estimate; the parcel's own share is replaced by its mean, so a
   * lone parcel does not flicker as it crosses cells.
   */
  compress(p: ParticlePool, dt: number, bodies: readonly Attractor[] = [], G = 1): void {
    this.deposit(p);
    this.heat(p, dt, bodies, G);
  }

  /** First half of `compress`: the mass grid, apart so the engine can spread the cost. */
  deposit(p: ParticlePool): void {
    const { flags, posX, posY, posZ, mass, density } = p;
    const { cubes, nodes } = this;
    // Sized for the parcels in use, in powers of two, so it grows a few times at most.
    if (this.cubeOfParcel.length < p.count) {
      const size = 2 ** Math.ceil(Math.log2(p.count));
      this.cubeOfParcel = new Int32Array(size);
      this.weight = new Float64Array(8 * size);
      this.cubeNode = new Int32Array(8 * size);
      this.nodeMass = new Float64Array(8 * size);
      this.nodeHeat = new Float64Array(8 * size);
      cubes.grow(size);
      nodes.grow(8 * size);
    }
    const { cubeOfParcel, weight, cubeNode, nodeMass, nodeHeat } = this;
    for (let i = 0; i < p.count; i++) {
      cubeOfParcel[i] = -1;
      if (!(flags[i] & PARTICLE_FLAG_ALIVE) || !(mass[i] > 0)) continue;
      const x = posX[i] / DENSITY_CELL, y = posY[i] / DENSITY_CELL, z = posZ[i] / DENSITY_CELL;
      const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
      const fx = x - ix, fy = y - iy, fz = z - iz;
      const before = cubes.size;
      const cube = cubes.index(ix, iy, iz);
      if (cube === before) {
        for (let c = 0; c < 8; c++) {
          const known = nodes.size;
          const node = nodes.index(ix + (c & 1), iy + ((c >> 1) & 1), iz + (c >> 2));
          if (node === known) nodeMass[node] = nodeHeat[node] = 0;
          cubeNode[8 * cube + c] = node;
        }
      }
      cubeOfParcel[i] = cube;
      if (density[i] < 0) density[i] = 0;
      for (let c = 0; c < 8; c++) {
        const w = (c & 1 ? fx : 1 - fx) * (c & 2 ? fy : 1 - fy) * (c & 4 ? fz : 1 - fz);
        weight[8 * i + c] = w;
        nodeMass[cubeNode[8 * cube + c]] += w * mass[i];
      }
    }
    cubes.clear();
    nodes.clear();
  }

  /**
   * Second half: heat from the change of density. A slot refilled since `deposit`
   * is not in the grid (density −1) and waits for the next pass.
   */
  heat(p: ParticlePool, dt: number, bodies: readonly Attractor[] = [], G = 1): void {
    const { flags, posX, posY, posZ, mass, density, compression, squeeze } = p;
    const { cubeOfParcel, weight, cubeNode, nodeMass, nodeHeat } = this;
    const inGrid = (i: number) => flags[i] & PARTICLE_FLAG_ALIVE && density[i] >= 0 && cubeOfParcel[i] >= 0;
    for (let i = 0; i < p.count; i++) {
      if (!inGrid(i)) continue;
      const cube = cubeOfParcel[i];
      let rho = 0, self = 0;
      for (let c = 0; c < 8; c++) {
        const w = weight[8 * i + c];
        rho += w * nodeMass[cubeNode[8 * cube + c]];
        self += w * w;
      }
      rho += mass[i] * (SELF - self);
      const change = density[i] > 0 && rho > 0 ? (rho / density[i]) ** ADIABAT : 1;
      density[i] = rho;
      let pull = 0;
      for (const b of bodies) {
        // Inside a body the pull does not grow without end.
        const d2 = Math.max(b.radius ** 2, (posX[i] - b.posX) ** 2 + (posY[i] - b.posY) ** 2 + (posZ[i] - b.posZ) ** 2);
        if (b.active) pull = Math.max(pull, b.mass / (d2 * Math.sqrt(d2)));
      }
      const rate = dt * Math.max(1 / COOLING, Math.sqrt(G * pull) / BETA);
      const kept = Math.exp(-rate);
      // The squeeze acts over the whole step, so the new heat radiates only for part of it.
      // A steady compression then heats the same however far apart the passes are; a sudden jump does not.
      const added = compression[i] * (change - 1) * (rate > 0 ? (1 - kept) / rate : 1);
      compression[i] = Math.min(8, Math.max(0.25, 1 + (compression[i] - 1) * kept + added));
      for (let c = 0; c < 8; c++) nodeHeat[cubeNode[8 * cube + c]] += weight[8 * i + c] * mass[i] * compression[i];
    }
    // One parcel's own estimate is noisy, so the shown factor is the mass mean around it.
    for (let i = 0; i < p.count; i++) {
      if (!inGrid(i)) continue;
      const cube = cubeOfParcel[i];
      let sum = 0, around = 0;
      for (let c = 0; c < 8; c++) {
        const node = cubeNode[8 * cube + c], w = weight[8 * i + c];
        sum += w * nodeHeat[node];
        around += w * nodeMass[node];
      }
      squeeze[i] = sum / around;
    }
  }

  /** `strength` in (0, 1] is the share of relative motion removed now. */
  apply(p: ParticlePool, strength: number): void {
    const { slot, used, cellOf, keys, sum, count } = this;
    const { flags, posX, posY, posZ, velX, velY, velZ, mass, temp } = p;
    let cells = 0;
    for (let i = 0; i < p.count; i++) {
      cellOf[i] = -1;
      if (!(flags[i] & PARTICLE_FLAG_ALIVE) || !(mass[i] > 0)) continue;
      const x = Math.floor(posX[i] / CELL), y = Math.floor(posY[i] / CELL), z = Math.floor(posZ[i] / CELL);
      let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (SLOTS - 1);
      let cell = slot[h];
      while (cell >= 0 && (keys[3 * cell] !== x || keys[3 * cell + 1] !== y || keys[3 * cell + 2] !== z)) {
        h = (h + 1) & (SLOTS - 1);
        cell = slot[h];
      }
      if (cell < 0) {
        cell = cells++;
        slot[h] = cell;
        used[cell] = h;
        keys[3 * cell] = x;
        keys[3 * cell + 1] = y;
        keys[3 * cell + 2] = z;
        count[cell] = 0;
        sum.fill(0, STRIDE * cell, STRIDE * (cell + 1));
      }
      cellOf[i] = cell;
      count[cell]++;
      const s = STRIDE * cell, m = mass[i];
      sum[s] += m;
      sum[s + 1] += m * posX[i]; sum[s + 2] += m * posY[i]; sum[s + 3] += m * posZ[i];
      sum[s + 4] += m * velX[i]; sum[s + 5] += m * velY[i]; sum[s + 6] += m * velZ[i];
    }
    for (let c = 0; c < cells; c++) {
      slot[used[c]] = -1;
      const s = STRIDE * c, m = sum[s];
      for (let k = 1; k < 7; k++) sum[s + k] /= m;
    }
    // Second moments (7..12) and velocity-position moments (13..21) about each centre.
    for (let i = 0; i < p.count; i++) {
      const c = cellOf[i];
      if (c < 0 || count[c] < MIN_PARCELS) continue;
      const s = STRIDE * c, m = mass[i];
      const x = posX[i] - sum[s + 1], y = posY[i] - sum[s + 2], z = posZ[i] - sum[s + 3];
      const u = velX[i] - sum[s + 4], v = velY[i] - sum[s + 5], w = velZ[i] - sum[s + 6];
      sum[s + 7] += m * x * x;
      sum[s + 8] += m * y * y;
      sum[s + 9] += m * z * z;
      sum[s + 10] += m * x * y;
      sum[s + 11] += m * x * z;
      sum[s + 12] += m * y * z;
      sum[s + 13] += m * u * x; sum[s + 14] += m * u * y; sum[s + 15] += m * u * z;
      sum[s + 16] += m * v * x; sum[s + 17] += m * v * y; sum[s + 18] += m * v * z;
      sum[s + 19] += m * w * x; sum[s + 20] += m * w * y; sum[s + 21] += m * w * z;
    }
    // Least-squares flow v = V + J·r: replace the moments with J.
    for (let c = 0; c < cells; c++) {
      if (count[c] < MIN_PARCELS) continue;
      const s = STRIDE * c;
      const ridge = 1e-7 * (sum[s + 7] + sum[s + 8] + sum[s + 9]);
      const a = sum[s + 7] + ridge, b = sum[s + 8] + ridge, d = sum[s + 9] + ridge;
      const xy = sum[s + 10], xz = sum[s + 11], yz = sum[s + 12];
      const A = b * d - yz * yz, B = xz * yz - xy * d, D = xy * yz - xz * b;
      const det = a * A + xy * B + xz * D;
      if (!(det > 1e-12 * (a + b + d) ** 3)) { count[c] = 0; continue; }
      const E = a * d - xz * xz, F = xy * xz - a * yz, G = a * b - xy * xy;
      for (let row = s + 13; row < s + 22; row += 3) {
        const p0 = sum[row], p1 = sum[row + 1], p2 = sum[row + 2];
        sum[row] = (p0 * A + p1 * B + p2 * D) / det;
        sum[row + 1] = (p0 * B + p1 * E + p2 * F) / det;
        sum[row + 2] = (p0 * D + p1 * F + p2 * G) / det;
      }
    }
    for (let i = 0; i < p.count; i++) {
      const c = cellOf[i];
      if (c < 0 || count[c] < MIN_PARCELS) continue;
      const s = STRIDE * c;
      const x = posX[i] - sum[s + 1], y = posY[i] - sum[s + 2], z = posZ[i] - sum[s + 3];
      const du = strength * (sum[s + 4] + sum[s + 13] * x + sum[s + 14] * y + sum[s + 15] * z - velX[i]);
      const dv = strength * (sum[s + 5] + sum[s + 16] * x + sum[s + 17] * y + sum[s + 18] * z - velY[i]);
      const dw = strength * (sum[s + 6] + sum[s + 19] * x + sum[s + 20] * y + sum[s + 21] * z - velZ[i]);
      velX[i] += du;
      velY[i] += dv;
      velZ[i] += dw;
      temp[i] = Math.min(MAX_TEMP, temp[i] + HEAT * (du * du + dv * dv + dw * dw) / strength);
    }
  }
}

/** Two old torn parcels merge only this close, and with velocities this alike (share of the speed). */
const MERGE_RANGE = 0.4;
const MERGE_SPEED = 0.05;

/**
 * Bounds the number of torn parcels without moving any of them to a hole: while more than
 * `budget` parcels are older than `age`, close pairs from one star become one parcel with
 * their mass and momentum. The lost relative motion is heat, as in a collision.
 */
export function mergeDebris(p: ParticlePool, age: number, budget: number): void {
  const { flags, donor, posX, posY, posZ, velX, velY, velZ, mass, temp } = p;
  const old: number[] = [];
  for (let i = 0; i < p.count; i++) if (flags[i] & PARTICLE_FLAG_TIDAL && p.age[i] > age) old.push(i);
  let excess = old.length - budget;
  const waiting = new Map<string, number>();
  for (const i of old) {
    if (excess <= 0) return;
    const key = `${Math.floor(posX[i] / MERGE_RANGE)},${Math.floor(posY[i] / MERGE_RANGE)},${Math.floor(posZ[i] / MERGE_RANGE)},${donor[i]}`;
    const j = waiting.get(key);
    if (j === undefined
      || Math.hypot(posX[i] - posX[j], posY[i] - posY[j], posZ[i] - posZ[j]) > MERGE_RANGE
      || Math.hypot(velX[i] - velX[j], velY[i] - velY[j], velZ[i] - velZ[j])
        > MERGE_SPEED * Math.hypot(velX[j], velY[j], velZ[j])) {
      waiting.set(key, i);
      continue;
    }
    waiting.delete(key);
    const m = mass[i] + mass[j], a = mass[j] / m, b = mass[i] / m;
    const u = a * velX[j] + b * velX[i], v = a * velY[j] + b * velY[i], w = a * velZ[j] + b * velZ[i];
    const lost = (k: number) => HEAT * ((velX[k] - u) ** 2 + (velY[k] - v) ** 2 + (velZ[k] - w) ** 2);
    temp[j] = Math.min(MAX_TEMP, a * (temp[j] + lost(j)) + b * (temp[i] + lost(i)));
    for (const field of [posX, posY, posZ, p.accX, p.accY, p.accZ, p.age, p.compression, p.squeeze]) field[j] = a * field[j] + b * field[i];
    velX[j] = u; velY[j] = v; velZ[j] = w;
    mass[j] = m;
    // A heavier parcel is not a squeezed one: the next gas step measures its density anew.
    p.density[j] = -1;
    p.kill(i);
    excess--;
  }
}
