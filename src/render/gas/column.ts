import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_ASLEEP, type ParticlePool } from '../../physics/particlePool.ts';

type Vec3 = readonly [x: number, y: number, z: number];

/**
 * A disk seen along its normal, as side x side cells over the square of the outer radius, `across`
 * fastest. This grid is what the core of the gas hands to the render; a volume adds slabs along `normal`.
 */
export interface ColumnFrame {
  origin: Vec3;
  across: Vec3;
  down: Vec3;
  normal: Vec3;
  /** The annulus of the disk; gas inside and outside it is left out. */
  inner: number;
  radius: number;
  /** Half-height of the slab: gas counts by 1 - h^2 of its height in this unit. */
  height: number;
  side: number;
}

/** Bytes of the frame as the card reads it (COLUMN in gas.wgsl.ts): the same numbers, four vectors. */
export function packFrame(f: ColumnFrame, unit: number, count: number): ArrayBuffer {
  const data = new ArrayBuffer(80);
  new Float32Array(data).set([...f.origin, f.radius, ...f.across, f.inner, ...f.down, f.height, ...f.normal, unit]);
  new Uint32Array(data).set([f.side, count], 16);
  return data;
}

/**
 * Add the column mass of the CPU parcels to `cells`; `only` keeps live parcels with those flags.
 * Without it, sleeping parcels count too: they are the disk until the grid of the card is back.
 */
export function columnMass(p: ParticlePool, f: ColumnFrame, cells: Float32Array, only = 0): void {
  const { side, inner, radius, height } = f;
  const [ox, oy, oz] = f.origin, [ax, ay, az] = f.across, [bx, by, bz] = f.down, [nx, ny, nz] = f.normal;
  const scale = side / (2 * radius), offset = (side - 1) / 2;
  const need = PARTICLE_FLAG_ALIVE | only, asleep = only ? 0 : PARTICLE_FLAG_ASLEEP;
  for (let i = 0; i < p.count; i++) {
    if ((p.flags[i] & need) !== need && !(p.flags[i] & asleep)) continue;
    const dx = p.posX[i] - ox, dy = p.posY[i] - oy, dz = p.posZ[i] - oz;
    const h = (dx * nx + dy * ny + dz * nz) / height;
    if (Math.abs(h) >= 1) continue;
    const a = dx * ax + dy * ay + dz * az;
    const b = dx * bx + dy * by + dz * bz;
    const r2 = a * a + b * b;
    if (r2 <= inner * inner || r2 >= radius * radius) continue;
    const u = offset + scale * a, v = offset + scale * b;
    if (u < 0 || v < 0 || u >= side - 1 || v >= side - 1) continue;
    const col = Math.floor(u), row = Math.floor(v);
    const fu = u - col, fv = v - row;
    const j = row * side + col;
    const m = p.mass[i] * (1 - h * h);
    cells[j] += m * (1 - fu) * (1 - fv);
    cells[j + 1] += m * fu * (1 - fv);
    cells[j + side] += m * (1 - fu) * fv;
    cells[j + side + 1] += m * fu * fv;
  }
}
