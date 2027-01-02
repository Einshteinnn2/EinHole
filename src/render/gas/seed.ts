import type { PhysicsEngine } from '../../physics/engine.ts';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL, SUPPLIED_GAS } from '../../physics/particlePool.ts';

/** Floats per GPU parcel: position, alive flag, velocity, signed mass (MOVE). */
export const GAS_STRIDE = 8;
/** Gas parcels of the full picture, and the fewest a device gets: the gas is always there. */
export const FULL = 100_000;
export const FEWEST = 25_000;
/** Arc along its own orbit over which a parent parcel is spread, radians. */
const SPREAD = 0.24;

/**
 * GPU parcels from the CPU disk parcels. Each child is its parent turned along
 * the parent's own orbit about the hole that pulls it most, so radius, speed
 * and orbital plane stay the same.
 */
export function seedGas(engine: PhysicsEngine, count: number, random: () => number): Float32Array<ArrayBuffer> {
  engine.wakeGas();
  const p = engine.particles;
  const holes = engine.bodies.filter((b) => b.active && b.kind === 'black_hole');
  const parents: number[] = [];
  for (let i = 0; i < p.count; i++) {
    if (p.flags[i] & PARTICLE_FLAG_ALIVE && !(p.flags[i] & PARTICLE_FLAG_TIDAL)) parents.push(i);
  }
  const out = new Float32Array(count * GAS_STRIDE);
  if (!parents.length || !holes.length) return out;
  for (let k = 0; k < count; k++) {
    // Spread the children evenly over the parents: every disk keeps its share of the mass.
    const i = parents[Math.floor((k * parents.length) / count)];
    let owner = holes[0], pull = 0;
    for (const h of holes) {
      const strength = h.mass / ((h.posX - p.posX[i]) ** 2 + (h.posY - p.posY[i]) ** 2 + (h.posZ - p.posZ[i]) ** 2);
      if (strength > pull) { pull = strength; owner = h; }
    }
    const rx = p.posX[i] - owner.posX, ry = p.posY[i] - owner.posY, rz = p.posZ[i] - owner.posZ;
    const vx = p.velX[i] - owner.velX, vy = p.velY[i] - owner.velY, vz = p.velZ[i] - owner.velZ;
    let nx = ry * vz - rz * vy, ny = rz * vx - rx * vz, nz = rx * vy - ry * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length; ny /= length; nz /= length;
    const angle = (random() - 0.5) * SPREAD;
    const c = Math.cos(angle), s = Math.sin(angle);
    // Rotation in the orbital plane: r and v are both normal to n.
    out.set([
      owner.posX + c * rx + s * (ny * rz - nz * ry),
      owner.posY + c * ry + s * (nz * rx - nx * rz),
      owner.posZ + c * rz + s * (nx * ry - ny * rx),
      1,
      owner.velX + c * vx + s * (ny * vz - nz * vy),
      owner.velY + c * vy + s * (nz * vx - nx * vz),
      owner.velZ + c * vz + s * (nx * vy - ny * vx),
      // The parent's mass over its children; below zero for supplied gas, which weighs nothing.
      (p.donor[i] === SUPPLIED_GAS ? -1 : 1) * p.mass[i] * parents.length / count,
    ], k * GAS_STRIDE);
  }
  return out;
}
