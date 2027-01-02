/** What never comes back: outside the scene with escape energy. */
import { norm } from './types.ts';
import { holePotential } from './laws.ts';
import { PARTICLE_FLAG_ALIVE, type ParticlePool } from './particlePool.ts';
import type { MassiveBody, PhysicsConfig } from './types.ts';

/** Mass, centre and mean velocity of bodies and gas. */
export interface SystemState { mass: number; x: number; y: number; z: number; vx: number; vy: number; vz: number }

export function sumSystem(s: SystemState, bodies: readonly MassiveBody[], particles: ParticlePool): void {
  s.mass = s.x = s.y = s.z = s.vx = s.vy = s.vz = 0;
  const add = (m: number, x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
    s.mass += m;
    s.x += m * x; s.y += m * y; s.z += m * z;
    s.vx += m * vx; s.vy += m * vy; s.vz += m * vz;
  };
  for (const b of bodies) {
    if (b.active) add(b.mass, b.posX, b.posY, b.posZ, b.velX, b.velY, b.velZ);
  }
  const p = particles;
  for (let i = 0; i < p.count; i++) {
    if (p.flags[i] & PARTICLE_FLAG_ALIVE) {
      add(p.mass[i], p.posX[i], p.posY[i], p.posZ[i], p.velX[i], p.velY[i], p.velZ[i]);
    }
  }
  const inverse = s.mass > 0 ? 1 / s.mass : 0;
  s.x *= inverse; s.y *= inverse; s.z *= inverse;
  s.vx *= inverse; s.vy *= inverse; s.vz *= inverse;
}

/**
 * Moving away with escape energy, both about the centre of mass of everything
 * in the scene and relative to every body that could hold it.
 */
export function unbound(s: SystemState, bodies: readonly MassiveBody[], config: PhysicsConfig,
  x: number, y: number, z: number, vx: number, vy: number, vz: number, own?: MassiveBody): boolean {
  const m = own?.mass ?? 0;
  const rest = s.mass - m;
  // A body that is the whole system has nothing to escape from.
  if (rest <= s.mass * 1e-9) return false;
  const dx = x - s.x, dy = y - s.y, dz = z - s.z;
  const ux = vx - s.vx, uy = vy - s.vy, uz = vz - s.vz;
  // Two bodies about their common centre: v²/2 > G (M − m)³ / (M² r).
  const pull = config.G * rest ** 3 / (s.mass ** 2 * norm(dx, dy, dz));
  if (dx * ux + dy * uy + dz * uz <= 0 || ux * ux + uy * uy + uz * uz <= 2 * pull) return false;
  return !bodies.some((o) => {
    if (!o.active || o === own) return false;
    const wx = vx - o.velX, wy = vy - o.velY, wz = vz - o.velZ;
    const d = norm(x - o.posX, y - o.posY, z - o.posZ);
    // The same law as the motion: Paczynski-Wiita between a hole and anything else.
    const hole = o.kind === 'black_hole', G = config.G;
    const depth = config.usePaczynskiWiita && hole !== (own?.kind === 'black_hole')
      ? -holePotential(G, o.radius, d) : G / d;
    return wx * wx + wy * wy + wz * wz <= 2 * (o.mass + m) * depth;
  });
}
