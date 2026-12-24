import { PARTICLE_FLAG_ALIVE, type ParticlePool } from './particlePool.ts';

/** Edge of one collision cell in scene units. */
const CELL = 0.9;
const SLOTS = 1 << 17;
/** Kelvin gained per (scene unit / second)² of random motion turned into heat. */
const HEAT = 1400;
const MAX_TEMP = 22000;
/** A linear flow needs more parcels than it has free terms. */
const MIN_PARCELS = 6;
const STRIDE = 22;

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
