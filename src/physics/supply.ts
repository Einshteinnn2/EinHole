/** New gas of the endless supply: into the common ring of a pair, or into one hole's disk. */
import { diskEdge } from './laws.ts';
import { PARTICLE_FLAG_ALIVE, SUPPLIED_GAS, type ParticlePool } from './particlePool.ts';
import { circularOrbitalSpeed, RING_SUPPLY_RADIUS, type MassiveBody, type PhysicsConfig } from './types.ts';

/**
 * Supply of the common ring: a circle about the pair's centre of mass at the Keplerian speed of
 * both masses, in the ring's plane. Gravity alone then shapes the streams.
 */
export function ringStream(p: ParticlePool, index: number, one: MassiveBody, two: MassiveBody,
  ringSupply: number, G: number, rng: () => number): number {
  const total = one.mass + two.mass;
  const mean = (a: number, b: number) => (a * one.mass + b * two.mass) / total;
  const dx = two.posX - one.posX, dz = two.posZ - one.posZ;
  const r = RING_SUPPLY_RADIUS * Math.min(ringSupply, Math.hypot(dx, dz));
  const turn = Math.sign(dx * (two.velZ - one.velZ) - dz * (two.velX - one.velX)) || 1;
  const angle = rng() * Math.PI * 2, height = (rng() - 0.5) * 0.04 * r;
  const ca = Math.cos(angle), sa = Math.sin(angle), speed = turn * Math.sqrt((G * total) / r);
  const mass = p.mass[index];
  placeSupplied(p, rng, index,
    mean(one.posX, two.posX) + r * ca, mean(one.posY, two.posY) + height, mean(one.posZ, two.posZ) + r * sa,
    mean(one.velX, two.velX) - speed * sa, mean(one.velY, two.velY), mean(one.velZ, two.velZ) + speed * ca);
  p.donor[index] = SUPPLIED_GAS;
  return mass;
}

/** The slot now holds new gas: nothing was measured on it yet. */
function placeSupplied(p: ParticlePool, rng: () => number, index: number,
  x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
  p.posX[index] = x; p.posY[index] = y; p.posZ[index] = z;
  p.velX[index] = vx; p.velY[index] = vy; p.velZ[index] = vz;
  p.accX[index] = 0; p.accY[index] = 0; p.accZ[index] = 0;
  p.temp[index] = 3600 + rng() * 1400;
  p.density[index] = -1;
  p.compression[index] = 1;
  p.squeeze[index] = 1;
  p.donor[index] = 0;
  p.age[index] = 0;
  p.flags[index] = PARTICLE_FLAG_ALIVE;
}

/** A new parcel on a circular orbit in the hole's disk. Returns the mass added, 0 when no disk is left. */
export function diskStream(p: ParticlePool, index: number, bh: MassiveBody,
  bodies: readonly MassiveBody[], config: PhysicsConfig, rng: () => number): number {
  const rs = Math.max(bh.radius, 0.5);
  let rMin = rs * Math.max(bh.diskOuterMul * 0.72, 6.0);
  let rMax = rs * Math.max(bh.diskOuterMul * 1.15, 12.0);
  for (const o of bodies) {
    if (o === bh || !o.active || o.kind !== 'black_hole') continue;
    rMax = diskEdge(rMax, rs, Math.hypot(o.posX - bh.posX, o.posY - bh.posY, o.posZ - bh.posZ), bh.mass, o.mass);
    // Our choice: a cut disk is fed in its outer quarter.
    rMin = Math.min(rMin, 0.75 * rMax);
  }
  if (rMax === 0) {
    p.kill(index); // no disk to feed: the gas is gone
    return 0;
  }
  const r = rMin + rng() * (rMax - rMin);
  const angle = rng() * Math.PI * 2;
  const height = (rng() - 0.5) * rs * 0.55;

  const nx = bh.diskNormalX;
  const ny = bh.diskNormalY;
  const nz = bh.diskNormalZ;
  const ux = Math.abs(ny) < 0.9 ? 0 : 1;
  const uy = Math.abs(ny) < 0.9 ? 1 : 0;
  const uz = 0;

  let t1x = uy * nz - uz * ny;
  let t1y = uz * nx - ux * nz;
  let t1z = ux * ny - uy * nx;
  const t1Len = Math.hypot(t1x, t1y, t1z) || 1;
  t1x /= t1Len;
  t1y /= t1Len;
  t1z /= t1Len;

  const t2x = ny * t1z - nz * t1y;
  const t2y = nz * t1x - nx * t1z;
  const t2z = nx * t1y - ny * t1x;

  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const rx = (ca * t1x + sa * t2x) * r + nx * height;
  const ry = (ca * t1y + sa * t2y) * r + ny * height;
  const rz = (ca * t1z + sa * t2z) * r + nz * height;

  const speed = circularOrbitalSpeed(
    bh.mass,
    r,
    config.G,
    config.c,
    config.usePaczynskiWiita,
    true
  );
  const dir = bh.spin >= 0 ? 1 : -1;
  const tx = (-sa * t1x + ca * t2x) * dir;
  const ty = (-sa * t1y + ca * t2y) * dir;
  const tz = (-sa * t1z + ca * t2z) * dir;

  const mass = p.mass[index];
  const jitter = () => 0.97 + rng() * 0.06;
  placeSupplied(p, rng, index, bh.posX + rx, bh.posY + ry, bh.posZ + rz,
    bh.velX + tx * speed * jitter(), bh.velY + ty * speed * jitter(), bh.velZ + tz * speed * jitter());
  // Test particles, as in the ring supply: an endless supply with weight would grow the hole.
  p.donor[index] = SUPPLIED_GAS;
  return mass;
}
