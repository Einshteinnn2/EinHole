import { PARTICLE_FLAG_ALIVE, type ParticlePool } from './particlePool.ts';

/** Edge of one collision cell in scene units. */
const CELL = 0.9;
const SLOTS = 1 << 17;
/** Kelvin gained per (scene unit / second)² of random motion turned into heat. */
const HEAT = 1400;
const MAX_TEMP = 22000;

/**
 * Sticky particles (Lin & Pringle 1976, the forerunner of SPH). Parcels that
 * share a cell collide: each moves toward the rigid-body motion of its cell,
 * which keeps the cell's momentum and angular momentum. The random motion that
 * is left over turns into heat, so crossing streams flash and then cool.
 */
export class GasCollisions {
  private readonly slot = new Int32Array(SLOTS).fill(-1);
  private readonly used: Int32Array;
  private readonly cellOf: Int32Array;
  private readonly keys: Int32Array;
  private readonly sum: Float64Array; // per cell: 16 accumulators
  private readonly count: Int32Array;

  constructor(capacity: number) {
    this.used = new Int32Array(capacity);
    this.cellOf = new Int32Array(capacity);
    this.keys = new Int32Array(3 * capacity);
    this.sum = new Float64Array(16 * capacity);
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
        sum.fill(0, 16 * cell, 16 * cell + 16);
      }
      cellOf[i] = cell;
      count[cell]++;
      const s = 16 * cell, m = mass[i];
      sum[s] += m;
      sum[s + 1] += m * posX[i]; sum[s + 2] += m * posY[i]; sum[s + 3] += m * posZ[i];
      sum[s + 4] += m * velX[i]; sum[s + 5] += m * velY[i]; sum[s + 6] += m * velZ[i];
    }
    for (let c = 0; c < cells; c++) {
      slot[used[c]] = -1;
      const s = 16 * c, m = sum[s];
      for (let k = 1; k < 7; k++) sum[s + k] /= m;
    }
    // Angular momentum (7..9) and inertia tensor (10..15) about each centre.
    for (let i = 0; i < p.count; i++) {
      const c = cellOf[i];
      if (c < 0 || count[c] < 3) continue;
      const s = 16 * c, m = mass[i];
      const x = posX[i] - sum[s + 1], y = posY[i] - sum[s + 2], z = posZ[i] - sum[s + 3];
      const u = velX[i] - sum[s + 4], v = velY[i] - sum[s + 5], w = velZ[i] - sum[s + 6];
      sum[s + 7] += m * (y * w - z * v);
      sum[s + 8] += m * (z * u - x * w);
      sum[s + 9] += m * (x * v - y * u);
      sum[s + 10] += m * (y * y + z * z);
      sum[s + 11] += m * (x * x + z * z);
      sum[s + 12] += m * (x * x + y * y);
      sum[s + 13] -= m * x * y;
      sum[s + 14] -= m * x * z;
      sum[s + 15] -= m * y * z;
    }
    // Replace L with the angular velocity of the rigid motion, I⁻¹L.
    for (let c = 0; c < cells; c++) {
      if (count[c] < 3) continue;
      const s = 16 * c;
      const lx = sum[s + 7], ly = sum[s + 8], lz = sum[s + 9];
      const a = sum[s + 10], b = sum[s + 11], d = sum[s + 12];
      const xy = sum[s + 13], xz = sum[s + 14], yz = sum[s + 15];
      const A = b * d - yz * yz, B = xz * yz - xy * d, C = xy * yz - xz * b;
      const det = a * A + xy * B + xz * C;
      // Parcels on one line have no defined spin axis. Leave them alone.
      if (!(det > 1e-9 * (a + b + d) ** 3)) { count[c] = 0; continue; }
      const E = a * d - xz * xz, F = xy * xz - a * yz, G = a * b - xy * xy;
      sum[s + 7] = (A * lx + B * ly + C * lz) / det;
      sum[s + 8] = (B * lx + E * ly + F * lz) / det;
      sum[s + 9] = (C * lx + F * ly + G * lz) / det;
    }
    for (let i = 0; i < p.count; i++) {
      const c = cellOf[i];
      if (c < 0 || count[c] < 3) continue;
      const s = 16 * c;
      const x = posX[i] - sum[s + 1], y = posY[i] - sum[s + 2], z = posZ[i] - sum[s + 3];
      const wx = sum[s + 7], wy = sum[s + 8], wz = sum[s + 9];
      const du = strength * (sum[s + 4] + wy * z - wz * y - velX[i]);
      const dv = strength * (sum[s + 5] + wz * x - wx * z - velY[i]);
      const dw = strength * (sum[s + 6] + wx * y - wy * x - velZ[i]);
      velX[i] += du;
      velY[i] += dv;
      velZ[i] += dw;
      temp[i] = Math.min(MAX_TEMP, temp[i] + HEAT * (du * du + dv * dv + dw * dw) / strength);
    }
  }
}
