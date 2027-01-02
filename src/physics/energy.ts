import { norm } from './types.ts';
import type { ParticlePool } from './particlePool.ts';
import { holePotential } from './laws.ts';
import type { MassiveBody, PhysicsConfig } from './types.ts';

/** Energy of the bodies; the gas is not counted. */
export function systemEnergy(bodies: readonly MassiveBody[], config: PhysicsConfig): { kineticEnergy: number; potentialEnergy: number; totalEnergy: number } {
  const n = bodies.length;
  const G = config.G;
  const eps2 = config.softening * config.softening;

  let kineticEnergy = 0;
  let potentialEnergy = 0;

  for (let i = 0; i < n; i++) {
    const bi = bodies[i];
    if (!bi.active) continue;
    const v2 = bi.velX * bi.velX + bi.velY * bi.velY + bi.velZ * bi.velZ;
    kineticEnergy += 0.5 * bi.mass * v2;

    for (let j = i + 1; j < n; j++) {
      const bj = bodies[j];
      if (!bj.active) continue;
      const dx = bj.posX - bi.posX;
      const dy = bj.posY - bi.posY;
      const dz = bj.posZ - bi.posZ;
      const r = Math.sqrt(dx * dx + dy * dy + dz * dz + eps2);
      const hi = bi.kind === 'black_hole', hj = bj.kind === 'black_hole';
      potentialEnergy += bi.mass * bj.mass * (hi !== hj && config.usePaczynskiWiita
        ? holePotential(G, hi ? bi.radius : bj.radius, norm(dx, dy, dz))
        : -G / r);
    }
  }

  return {
    kineticEnergy,
    potentialEnergy,
    totalEnergy: kineticEnergy + potentialEnergy,
  };
}

/** Linear momentum of bodies and gas. */
export function systemMomentum(bodies: readonly MassiveBody[], particles: ParticlePool): [number, number, number] {
  let mx = 0;
  let my = 0;
  let mz = 0;

  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    if (!b.active) continue;
    mx += b.mass * b.velX;
    my += b.mass * b.velY;
    mz += b.mass * b.velZ;
  }

  const p = particles;
  for (let i = 0; i < p.count; i++) {
    if (!p.flags[i]) continue;
    const pm = p.mass[i];
    mx += pm * p.velX[i];
    my += pm * p.velY[i];
    mz += pm * p.velZ[i];
  }

  return [mx, my, mz];
}
