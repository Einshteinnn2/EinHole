/** The parcel pool apart from any force: the orbit a parcel belongs to, and more or fewer parcels. */
import { norm } from './types.ts';
import { PARTICLE_FLAG_ALIVE, type ParticlePool } from './particlePool.ts';
import type { MassiveBody } from './types.ts';

/** Where a thing is and how it moves. */
export type Frame = Pick<MassiveBody, 'posX' | 'posY' | 'posZ' | 'velX' | 'velY' | 'velZ'>;

/** Index of the hole in whose Hill region the point lies (half way to every other), else -1. */
export function hillOwner(holes: readonly (Frame & { mass: number })[], x: number, y: number, z: number): number {
  let owner = -1, pull = 0;
  holes.forEach((h, j) => {
    const strength = h.mass / ((x - h.posX) ** 2 + (y - h.posY) ** 2 + (z - h.posZ) ** 2);
    if (strength > pull) { pull = strength; owner = j; }
  });
  const o = holes[owner];
  return o && holes.every((h) => h === o || norm(x - o.posX, y - o.posY, z - o.posZ)
    < 0.5 * norm(h.posX - o.posX, h.posY - o.posY, h.posZ - o.posZ)) ? owner : -1;
}

export function barycentre(bodies: readonly (Frame & { mass: number })[]): Frame {
  const c = { posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0 };
  const M = bodies.reduce((sum, b) => sum + b.mass, 0);
  for (const b of bodies) {
    const w = b.mass / M;
    c.posX += w * b.posX; c.posY += w * b.posY; c.posZ += w * b.posZ;
    c.velX += w * b.velX; c.velY += w * b.velY; c.velZ += w * b.velZ;
  }
  return c;
}

/** Rotate a parcel about the axis it orbits and put the copy into `slot`. */
export function copyAlongOrbit(p: ParticlePool, from: number, slot: number,
  bodies: readonly MassiveBody[], rng: () => number): void {
  const holes = bodies.filter((b) => b.active && b.kind === 'black_hole');
  // Gas outside every Hill sphere orbits the pair, not one hole.
  const j = hillOwner(holes, p.posX[from], p.posY[from], p.posZ[from]);
  const frame = j < 0 ? barycentre(holes) : holes[j];
  const c = { x: frame.posX, y: frame.posY, z: frame.posZ, vx: frame.velX, vy: frame.velY, vz: frame.velZ,
    nx: j < 0 ? 0 : holes[j].diskNormalX, ny: j < 0 ? 1 : holes[j].diskNormalY, nz: j < 0 ? 0 : holes[j].diskNormalZ };
  const angle = rng() * 2 * Math.PI;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const turn = (x: number, y: number, z: number): [number, number, number] => {
    const dot = (x * c.nx + y * c.ny + z * c.nz) * (1 - cos);
    return [
      x * cos + (c.ny * z - c.nz * y) * sin + c.nx * dot,
      y * cos + (c.nz * x - c.nx * z) * sin + c.ny * dot,
      z * cos + (c.nx * y - c.ny * x) * sin + c.nz * dot,
    ];
  };
  const [x, y, z] = turn(p.posX[from] - c.x, p.posY[from] - c.y, p.posZ[from] - c.z);
  const [vx, vy, vz] = turn(p.velX[from] - c.vx, p.velY[from] - c.vy, p.velZ[from] - c.vz);
  p.setParticle(slot, c.x + x, c.y + y, c.z + z, c.vx + vx, c.vy + vy, c.vz + vz,
    p.temp[from], p.mass[from]);
  p.age[slot] = p.age[from];
  p.donor[slot] = p.donor[from];
}

/**
 * `goal` disk parcels with the same total mass. Fewer: every n-th parcel goes. More: `copy`
 * fills a new slot from an old parcel. Returns false when nothing changes.
 */
export function regrid(p: ParticlePool, goal: number, copy: (from: number, slot: number) => void): boolean {
  const gas: number[] = [];
  for (let i = 0; i < p.count; i++) {
    if (p.flags[i] === PARTICLE_FLAG_ALIVE) gas.push(i);
  }
  const n = gas.length;
  if (!n || goal === n) return false;
  if (goal < n) {
    let total = 0, kept = 0;
    const survivors: number[] = [];
    for (let k = 0; k < n; k++) {
      const i = gas[k];
      total += p.mass[i];
      if (Math.floor(((k + 1) * goal) / n) > Math.floor((k * goal) / n)) {
        survivors.push(i);
        kept += p.mass[i];
      } else p.kill(i);
    }
    // Parcels differ in mass, so scale by what is really left.
    for (const i of survivors) p.mass[i] *= total / kept;
  } else {
    const add = Math.min(goal - n, p.capacity - p.aliveCount);
    let total = 0, copied = 0;
    for (const i of gas) total += p.mass[i];
    for (let k = 0; k < add; k++) copied += p.mass[gas[k % n]];
    for (const i of gas) p.mass[i] *= total / (total + copied);
    for (let k = 0; k < add; k++) {
      const slot = p.acquireSlot(p.capacity);
      if (p.flags[slot]) break; // taken, asleep included
      copy(gas[k % n], slot);
    }
  }
  return true;
}
