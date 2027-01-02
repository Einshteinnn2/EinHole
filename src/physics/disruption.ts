/** A star past its tidal limit: overflow through the inner point, or the whole star torn apart. */
import { norm } from './types.ts';
import { DENSITY_CELL } from './collisions.ts';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL, type ParticlePool } from './particlePool.ts';
import { tidalField } from './tides.ts';
import type { MassiveBody, PhysicsConfig } from './types.ts';

/** Mirrored parcel pairs a fully disrupted star breaks into. */
const DISRUPTION_PAIRS = 1200;

/** Distance of the inner Lagrange point from the donor, per separation: where the two pulls
 *  and the centrifugal force cancel on the line between the stars (circular orbit). */
function innerPoint(donor: number, companion: number): number {
  let low = 0, high = 1;
  for (let i = 0; i < 40; i++) {
    const x = (low + high) / 2;
    const force = companion / (1 - x) ** 2 - donor / x ** 2 + (donor + companion) * x - companion;
    if (force < 0) low = x; else high = x;
  }
  return low;
}

/** What a break-up reads and changes. */
export interface Disrupted {
  bodies: MassiveBody[];
  config: PhysicsConfig;
  particles: ParticlePool;
  rng: () => number;
  /** Slots of torn-off parcels; new ones are appended. */
  tidal: number[];
  /** Parcels of a torn star whose density is not yet measured, by star id. */
  unmeasured: Map<number, number[]>;
}

/**
 * Reads only the parcels of the break-up: those shed before it lie apart at the tips and
 * are not the ball the law starts from. The grid holds mass per cell.
 */
export function measureDonors(particles: ParticlePool, unmeasured: Map<number, number[]>, donorDensity: Map<number, number>): void {
  const { density, mass, donor } = particles;
  for (const [id, slots] of unmeasured) {
    let sum = 0, weight = 0;
    for (const i of slots) {
      if (donor[i] !== id || !(density[i] > 0)) continue;
      // The mean of rho^(2/3), the column: the drawn mass of the fresh debris is then its own.
      sum += Math.cbrt(density[i]) ** 2 * mass[i];
      weight += mass[i];
    }
    if (!weight) continue;
    donorDensity.set(id, (sum / weight) ** 1.5 / DENSITY_CELL ** 3);
    unmeasured.delete(id);
  }
}

export function disruptStars(dt: number, world: Disrupted): void {
  const { bodies, config, particles: p, rng, tidal, unmeasured } = world;
  for (const star of bodies) {
    const tide = tidalField(bodies, config, star);
    if (!tide || tide.distance >= tide.roche) continue;
    // Approximate overflow on a stellar dynamical time. Inside the tidal
    // radius R (M/m)^(1/3) no equilibrium remnant remains (Rees 1988).
    const dynamicalTime = Math.sqrt(star.radius ** 3 / (config.G * star.mass));
    const overflow = 1 - tide.distance / tide.roche;
    const disrupted = tide.gradient * dynamicalTime ** 2 >= 2;
    const pairs = Math.min(disrupted ? DISRUPTION_PAIRS : 1, Math.floor((p.capacity - p.aliveCount) / 2));
    if (pairs === 0) continue;
    const fraction = disrupted ? 1 : Math.min(1, overflow ** 2 * dt / dynamicalTime);
    // A lobe overflows through its inner point only; a torn star leaves both ways.
    const sides = !disrupted && tide.source.kind !== 'black_hole' ? [1] : [1, -1];
    // A lobe never empties the star in one step: its recoil needs mass left behind.
    const mass = Math.fround(star.mass * Math.min(fraction, sides.length === 1 ? 0.5 : 1) / (sides.length * pairs));
    if (mass <= 0) continue;
    // A torn star sheds from its surface. An offset of R × stretch gave debris up to
    // five times the hole's potential difference across the star. A lobe overflows at
    // the inner Lagrange point (Lubow & Shu 1975), with the speed of sound.
    const lobe = sides.length === 1;
    const reach = lobe ? Math.max(1.001 * star.radius,
      tide.distance * innerPoint(star.mass, tide.source.mass)) : star.radius;
    const length = reach;
    const leg = norm(tide.x, tide.z);
    const ux = leg > 0 ? tide.z / leg : 1;
    const uz = leg > 0 ? -tide.x / leg : 0;
    // A star that overflows its lobe turns with the binary (Lubow & Shu 1975): gas at the
    // inner point moves with that rotation, slower than the star's centre around the companion.
    let wx = 0, wy = 0, wz = 0;
    let cx = 0, cy = 0, cz = 0;
    if (lobe) {
      const { source, distance, x, y, z } = tide;
      const vx = star.velX - source.velX, vy = star.velY - source.velY, vz = star.velZ - source.velZ;
      // omega = (r x v) / d^2, with r from the companion to the star.
      wx = -(y * vz - z * vy) / distance;
      wy = -(z * vx - x * vz) / distance;
      wz = -(x * vy - y * vx) / distance;
      // Sound speed over orbital speed. Algol: about 7 km/s over 240 km/s = 0.03, a value
      // used for every pair because scene units carry no temperature scale. Any small value
      // gives nearly the same stream (Lubow & Shu 1975).
      const sound = 0.03 * norm(wx, wy, wz) * distance;
      cx = sound * x; cy = sound * y; cz = sound * z;
    }
    let emitted = 0;
    for (; emitted < pairs; emitted++) {
      // Pool recycling can suggest a live slot. Never erase its mass.
      const near = p.acquireSlot(p.capacity);
      const far = sides.length === 2 ? p.acquireSlot(p.capacity) : -1;
      if (near === far || p.flags[near] || (far >= 0 && p.flags[far])) break;
      // Frozen-in release (Stone, Sari & Loeb 2013): a torn-off parcel keeps the
      // velocity of the star, so the energy spread and the stream come from
      // gravity alone. Before breakup, shed pairs at the tips. At disruption
      // cut a uniform sphere into mirrored layers of equal mass.
      // Lobe overflow starts at the inner Lagrange point and adds the sound speed (cx, cy, cz).
      const layer = disrupted ? 2 * Math.sin(Math.asin((emitted + 0.5) / pairs) / 3) : 1;
      const tip = length * layer;
      const angle = disrupted ? rng() * 2 * Math.PI : 0;
      const spread = disrupted ? length * Math.sqrt((1 - layer ** 2) * rng()) : 0;
      const u = spread * Math.cos(angle), v = spread * Math.sin(angle);
      const sx = tide.x * tip + u * ux + v * tide.y * uz;
      const sy = tide.y * tip + v * (tide.z * ux - tide.x * uz);
      const sz = tide.z * tip + u * uz - v * tide.y * ux;
      tidal.push(...(far < 0 ? [near] : [near, far]));
      for (const sign of sides) {
        p.setParticle(
          sign === 1 ? near : far,
          star.posX + sign * sx,
          star.posY + sign * sy,
          star.posZ + sign * sz,
          star.velX + wy * sz - wz * sy + cx,
          star.velY + wz * sx - wx * sz + cy,
          star.velZ + wx * sy - wy * sx + cz,
          // Nothing has heated the gas yet: it leaves at the surface temperature.
          star.colorTemp,
          mass,
          PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL
        );
        // A torn-off parcel is free of its star. Gas in a binary still feels both stars.
        if (!lobe) p.donor[sign === 1 ? near : far] = star.id;
      }
    }
    // Planet gas and gas of a star that only sheds keep their full column.
    if (disrupted && star.kind === 'star' && emitted > 0) {
      unmeasured.set(star.id, tidal.slice(-2 * emitted));
    }
    if (sides.length === 1 && emitted > 0) {
      // The star recoils: the gas it loses keeps the centre of mass and the momentum.
      const sx = tide.x * length, sy = tide.y * length, sz = tide.z * length;
      const k = mass * emitted / (star.mass - mass * emitted);
      star.posX -= k * sx;
      star.posY -= k * sy;
      star.posZ -= k * sz;
      star.velX -= k * (wy * sz - wz * sy + cx);
      star.velY -= k * (wz * sx - wx * sz + cy);
      star.velZ -= k * (wx * sy - wy * sx + cz);
    }
    if (emitted === pairs && disrupted) {
      star.active = false;
      star.mass = 0;
    } else {
      const lost = sides.length * mass * emitted;
      star.radius *= Math.cbrt(1 - lost / star.mass);
      star.mass -= lost;
    }
  }
}
