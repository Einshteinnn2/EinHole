import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL, SUPPLIED_GAS, type ParticlePool } from './particlePool.ts';
import { pairPull } from './laws.ts';

const LEAF = 12;
const MAX_DEPTH = 20;

/**
 * A mutual gravity tree with linear tidal corrections, inspired by Dehnen (2000, astro-ph/0003209).
 * Spatial bisection partitions live parcels. Every pair is counted once,
 * with equal and opposite forces, including between unequal mass cells.
 */
export class GasGravity {
  readonly ax: Float32Array;
  readonly ay: Float32Array;
  readonly az: Float32Array;
  private readonly order: Int32Array;
  private readonly children: Int32Array;
  private readonly begin: Int32Array;
  private readonly end: Int32Array;
  private readonly size: Float64Array;
  private readonly mass: Float64Array;
  private readonly x: Float64Array;
  private readonly y: Float64Array;
  private readonly z: Float64Array;
  private readonly fx: Float64Array;
  private readonly fy: Float64Array;
  private readonly fz: Float64Array;
  private readonly tide: Float64Array;
  private previousCount = 0;
  private count = 0;
  private budget = 0;
  private G = 0;
  private eps2 = 0;

  constructor(capacity: number) {
    this.ax = new Float32Array(capacity);
    this.ay = new Float32Array(capacity);
    this.az = new Float32Array(capacity);
    this.order = new Int32Array(capacity);
    // A binary tree with no empty children has at most 2N - 1 nodes.
    const n = 2 * capacity;
    this.tide = new Float64Array(6 * n);
    this.children = new Int32Array(n);
    this.begin = new Int32Array(n);
    this.end = new Int32Array(n);
    this.size = new Float64Array(n);
    this.mass = new Float64Array(n);
    this.x = new Float64Array(n);
    this.y = new Float64Array(n);
    this.z = new Float64Array(n);
    this.fx = new Float64Array(n);
    this.fy = new Float64Array(n);
    this.fz = new Float64Array(n);
  }

  compute(p: ParticlePool, G: number, softening: number): void {
    this.ax.fill(0);
    this.ay.fill(0);
    this.az.fill(0);
    if (p.count > this.order.length) throw new RangeError('GasGravity capacity exceeded');
    // Preserve local ordering across rebuilds while rechecking live membership.
    // New scenes start with age-zero parcels. Restart from slot order
    // even at the same count to make floating-point sums repeatable.
    if (this.previousCount !== p.count || p.age[0] === 0) {
      for (let i = 0; i < p.count; ++i) this.order[i] = i;
      this.previousCount = p.count;
    }
    let n = 0;
    for (let a = 0; a < p.count; ++a) {
      const i = this.order[a];
      // Torn-off stellar matter stays out. In the star, pressure balances its
      // self-gravity, and this model has no pressure: the bare pull between
      // parcels made the debris energy spread 1.6 times the frozen-in value.
      // Test gas (the external supply, the disks of a pair of holes) stays out as well.
      if ((p.flags[i] & (PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL)) === PARTICLE_FLAG_ALIVE && p.mass[i] > 0
        && p.donor[i] !== SUPPLIED_GAS) {
        this.order[a] = this.order[n];
        this.order[n++] = i;
      }
    }
    if (n < 2 || G === 0) return;
    this.G = G;
    this.eps2 = Math.max(1e-16, softening * softening);
    if (n <= 128) {
      this.direct(p, 0, n, 0, n);
      return;
    }
    this.count = 1;
    // Width-based opening can recurse deeply for very uneven densities.
    // Limit intercell refinements linearly, independent of the distribution.
    this.budget = 32 * n;
    this.build(p, 0, 0, n, 0);
    this.tide.fill(0, 0, 6 * this.count);
    this.interact(p, 0, 0);
    this.distribute(p);
  }

  private direct(p: ParticlePool, first: number, last: number, start: number, end: number) {
    for (let a = first; a < last; a++) {
      const i = this.order[a];
      const x = p.posX[i], y = p.posY[i], z = p.posZ[i], mi = p.mass[i];
      let ax = 0, ay = 0, az = 0;
      for (let b = first === start ? a + 1 : start; b < end; b++) {
        const j = this.order[b];
        const dx = p.posX[j] - x, dy = p.posY[j] - y, dz = p.posZ[j] - z;
        const d2 = dx * dx + dy * dy + dz * dz + this.eps2;
        const k = pairPull(this.G, d2);
        const ki = mi * k, kj = p.mass[j] * k;
        ax += dx * kj;
        ay += dy * kj;
        az += dz * kj;
        this.ax[j] -= dx * ki;
        this.ay[j] -= dy * ki;
        this.az[j] -= dz * ki;
      }
      this.ax[i] += ax;
      this.ay[i] += ay;
      this.az[i] += az;
    }
  }

  private build(p: ParticlePool, node: number, lo: number, hi: number, depth: number): void {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity;
    let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    let mass = 0, sx = 0, sy = 0, sz = 0;
    for (let a = lo; a < hi; a++) {
      const i = this.order[a];
      const x = p.posX[i], y = p.posY[i], z = p.posZ[i], m = p.mass[i];
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      z0 = Math.min(z0, z); z1 = Math.max(z1, z);
      mass += m;
      sx += m * x; sy += m * y; sz += m * z;
    }
    this.begin[node] = lo;
    this.end[node] = hi;
    this.mass[node] = mass;
    this.x[node] = sx / mass; this.y[node] = sy / mass; this.z[node] = sz / mass;
    this.fx[node] = this.fy[node] = this.fz[node] = 0;
    this.children[node] = 0;
    const w = Math.max(x1 - x0, y1 - y0, z1 - z0);
    this.size[node] = w;
    if (hi - lo <= LEAF || depth === MAX_DEPTH || w === 0) return;
    const axis = w === x1 - x0 ? p.posX : w === y1 - y0 ? p.posY : p.posZ;
    const split = (axis === p.posX ? x0 : axis === p.posY ? y0 : z0) + 0.5 * w;
    let mid = lo;
    for (let a = lo; a < hi; a++) {
      const i = this.order[a];
      if (axis[i] < split) {
        this.order[a] = this.order[mid];
        this.order[mid++] = i;
      }
    }
    if (mid === lo || mid === hi) return;
    const left = this.count;
    this.children[node] = left;
    this.count += 2;
    this.build(p, left, lo, mid, depth + 1);
    this.build(p, left + 1, mid, hi, depth + 1);
  }

  private interact(p: ParticlePool, a: number, b: number): void {
    const ca = this.children[a], cb = this.children[b];
    if (a === b) {
      if (ca) {
        this.interact(p, ca, ca);
        this.interact(p, ca + 1, ca + 1);
        this.interact(p, ca, ca + 1);
      } else if (this.end[a] - this.begin[a] <= LEAF) {
        this.direct(p, this.begin[a], this.end[a], this.begin[a], this.end[a]);
      }
      return;
    }
    const dx = this.x[b] - this.x[a], dy = this.y[b] - this.y[a], dz = this.z[b] - this.z[a];
    const d2 = dx * dx + dy * dy + dz * dz + this.eps2;
    const w = this.size[a] + this.size[b];
    // Bound refinement even for adversarial distributions. Never discard
    // a pair when the budget is spent, use the parent monopoles instead.
    // Tighten the field of neighboring cells. The closest leaf pairs
    // use direct summation, bounded by LEAF² pair evaluations.
    if (d2 < 0.47 * w * w && this.budget > 0) {
      this.budget--;
      if (ca && (!cb || this.size[a] >= this.size[b])) {
        this.interact(p, ca, b);
        this.interact(p, ca + 1, b);
        return;
      }
      if (cb) {
        this.interact(p, a, cb);
        this.interact(p, a, cb + 1);
        return;
      }
      const work = (this.end[a] - this.begin[a]) * (this.end[b] - this.begin[b]);
      if (d2 < 0.32 * w * w && work <= LEAF * LEAF) {
        this.direct(p, this.begin[a], this.end[a], this.begin[b], this.end[b]);
        return;
      }
    }
    // Extremely deep clumps can exhaust the subdivision limits. Limit
    // the field gradient in that case to the unresolved spatial scale.
    const softened = Math.max(d2, 0.25 * w * w);
    const k = this.G / (softened * Math.sqrt(softened));
    this.fx[a] += dx * k * this.mass[b];
    this.fy[a] += dy * k * this.mass[b];
    this.fz[a] += dz * k * this.mass[b];
    this.fx[b] -= dx * k * this.mass[a];
    this.fy[b] -= dy * k * this.mass[a];
    this.fz[b] -= dz * k * this.mass[a];
    // The gradient of softened acceleration is symmetric in the two cells.
    // Evaluate the linear variation inside each cell about its mass center.
    // Its mass-weighted mean is zero, preserving the mutual impulse above.
    const f = 3 / softened;
    const xx = k * (f * dx * dx - 1), yy = k * (f * dy * dy - 1), zz = k * (f * dz * dz - 1);
    const xy = k * f * dx * dy, yz = k * f * dy * dz, zx = k * f * dz * dx;
    const t = this.tide, l = 6 * a, r = 6 * b, ma = this.mass[a], mb = this.mass[b];
    t[l] += xx * mb; t[l + 1] += yy * mb; t[l + 2] += zz * mb;
    t[l + 3] += xy * mb; t[l + 4] += yz * mb; t[l + 5] += zx * mb;
    t[r] += xx * ma; t[r + 1] += yy * ma; t[r + 2] += zz * ma;
    t[r + 3] += xy * ma; t[r + 4] += yz * ma; t[r + 5] += zx * ma;
  }

  private distribute(p: ParticlePool) {
    for (let a = 0; a < this.count; a++) {
      const child = this.children[a];
      const t = this.tide, l = 6 * a;
      const xx = t[l], yy = t[l + 1], zz = t[l + 2], xy = t[l + 3], yz = t[l + 4], zx = t[l + 5];
      if (child) {
        for (let c = child; c <= child + 1; c++) {
          const dx = this.x[c] - this.x[a], dy = this.y[c] - this.y[a], dz = this.z[c] - this.z[a];
          this.fx[c] += this.fx[a] + dx * xx + dy * xy + dz * zx;
          this.fy[c] += this.fy[a] + dx * xy + dy * yy + dz * yz;
          this.fz[c] += this.fz[a] + dx * zx + dy * yz + dz * zz;
          for (let j = 0; j < 6; j++) t[6 * c + j] += t[l + j];
        }
        continue;
      }
      // Dense unresolved leaves use a softened linear interior field.
      const d2 = this.eps2 + this.size[a] * this.size[a];
      const k = this.end[a] - this.begin[a] > LEAF ? this.G * this.mass[a] / (d2 * Math.sqrt(d2)) : 0;
      for (let j = this.begin[a]; j < this.end[a]; j++) {
        const i = this.order[j];
        const dx = p.posX[i] - this.x[a], dy = p.posY[i] - this.y[a], dz = p.posZ[i] - this.z[a];
        this.ax[i] += this.fx[a] + dx * (xx - k) + dy * xy + dz * zx;
        this.ay[i] += this.fy[a] + dx * xy + dy * (yy - k) + dz * yz;
        this.az[i] += this.fz[a] + dx * zx + dy * yz + dz * (zz - k);
      }
    }
  }
}
