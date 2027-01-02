/** Two stars that merge, and the gas they shed. */
import { norm } from './types.ts';
import type { MassiveBody, PhysicsConfig } from './types.ts';
import { MERGER_EJECTA, PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL, type ParticlePool } from './particlePool.ts';
import { mainSequenceTemperature } from './mainSequence.ts';

/** Gas parcels each star sheds in a merger. Our choice: enough to show the tails. */
const COLLISION_PARCELS = 300;

/**
 * Two stars that touch merge when the pass loses enough orbit energy in the stars: periastron
 * inside the capture radius of Lai, Rasio & Shapiro 1993 as given by Rose et al. (eq. 1,
 * arXiv 2511.01811), or an orbit that is already bound. The remnant sheds the mass share of
 * Lombardi et al. 2002 (eq. 1, doi 10.1086/339060), with the radii of an n = 3 polytrope. The
 * shed gas starts just outside the remnant, on the far side of each star. Ejected means unbound:
 * it moves out at the escape speed and keeps the sideways motion of its star, which winds the
 * tails. The remnant takes what is left of mass centre, momentum and angular momentum (as its
 * rotation). Our choices: the cap shape, and a remnant radius that keeps the volume.
 * Not modelled: capture without contact, the mass lost in a pass that does not capture, and
 * gas that later falls back onto the remnant changing its rotation.
 * Returns true when the pair merged: the energy baseline then starts again.
 */
export function collideStars(a: MassiveBody, b: MassiveBody, p: ParticlePool, config: PhysicsConfig, tidal: number[]): boolean {
  const x = b.posX - a.posX, y = b.posY - a.posY, z = b.posZ - a.posZ;
  const r = norm(x, y, z), touch = a.radius + b.radius;
  if (r > touch) return false;
  const vx = b.velX - a.velX, vy = b.velY - a.velY, vz = b.velZ - a.velZ;
  const mu = config.G * (a.mass + b.mass);
  // The softened potential of the pair force, so the energy stays the same through the pass.
  const energy = (vx * vx + vy * vy + vz * vz) / 2 - mu / norm(r, config.softening);
  const h2 = (y * vz - z * vy) ** 2 + (z * vx - x * vz) ** 2 + (x * vy - y * vx) ** 2;
  const periastron = h2 / (mu * (1 + Math.sqrt(Math.max(0, 1 + (2 * energy * h2) / mu ** 2))));
  if (energy > 0) {
    // u = speed at infinity over escape speed at contact. The fit is for equal stars; unequal
    // ones use the mean mass (our choice). A mass unit is a solar mass.
    const u = Math.sqrt((energy * touch) / mu);
    const capture = 0.95 * ((a.mass + b.mass) / 10) ** 0.064 * (0.112 / u) ** (0.18 + Math.sqrt(u / 5.65));
    if (periastron > capture * touch) return false;
  }
  const total = a.mass + b.mass;
  const share = 0.157 * (a.mass * b.mass / total ** 2) * (0.4652 * touch) / (0.2833 * touch + 1.8 * periastron);

  const at = (axis: 'posX' | 'posY' | 'posZ' | 'velX' | 'velY' | 'velZ') => (a[axis] * a.mass + b[axis] * b.mass) / total;
  const com = [at('posX'), at('posY'), at('posZ')], cv = [at('velX'), at('velY'), at('velZ')];
  const reduced = (a.mass * b.mass) / total;
  const orbit = [reduced * (y * vz - z * vy), reduced * (z * vx - x * vz), reduced * (x * vy - y * vx)];
  const radius = Math.cbrt(a.radius ** 3 + b.radius ** 3);
  const n = r > 0 ? [x / r, y / r, z / r] : [1, 0, 0];
  const flat = norm(n[0], n[2]);
  const u = flat > 0 ? [n[2] / flat, 0, -n[0] / flat] : [1, 0, 0];
  const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  // What the shed gas takes, about the centre of mass and in its frame.
  let shed = 0;
  const moment = [0, 0, 0], momentum = [0, 0, 0], turned = [0, 0, 0];
  const count = Math.max(0, Math.min(COLLISION_PARCELS, Math.floor((p.capacity - p.aliveCount) / 2)));
  for (const star of [a, b]) {
    const side = star === a ? -1 : 1;
    const mass = count ? (share * star.mass) / count : 0;
    const own = [star.velX - cv[0], star.velY - cv[1], star.velZ - cv[2]];
    let emitted = 0;
    for (let k = 0; k < count; k++) {
      const slot = p.acquireSlot(p.capacity);
      if (p.flags[slot]) break; // taken, asleep included
      // A uniform cap of half angle 60 degrees around the star's side.
      const cos = 1 - 0.5 * ((k + 0.5) / count), sin = Math.sqrt(1 - cos * cos), turn = k * 2.399963;
      const dir = [0, 1, 2].map((i) => side * cos * n[i] + sin * (Math.cos(turn) * u[i] + Math.sin(turn) * v[i]));
      const d = 1.02 * radius;
      const q = dir.map((c) => c * d);
      const out = Math.sqrt((2 * mu) / d), along = own[0] * dir[0] + own[1] * dir[1] + own[2] * dir[2];
      const w = [0, 1, 2].map((i) => out * dir[i] + own[i] - along * dir[i]);
      for (let i = 0; i < 3; i++) {
        const j = (i + 1) % 3, l = (i + 2) % 3;
        moment[i] += mass * q[i];
        momentum[i] += mass * w[i];
        turned[i] += mass * (q[j] * w[l] - q[l] * w[j]);
      }
      p.setParticle(slot, com[0] + q[0], com[1] + q[1], com[2] + q[2], cv[0] + w[0], cv[1] + w[1], cv[2] + w[2],
        star.colorTemp, mass, PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL);
      p.donor[slot] = MERGER_EJECTA;
      tidal.push(slot);
      emitted++;
    }
    shed += mass * emitted;
    star.mass -= mass * emitted;
  }

  const [keep, gone] = a.mass >= b.mass ? [a, b] : [b, a];
  const M = total - shed;
  const offset = moment.map((m) => -m / M), drift = momentum.map((m) => -m / M);
  const spin = [0, 1, 2].map((i) => {
    const j = (i + 1) % 3, l = (i + 2) % 3;
    return orbit[i] - turned[i] - M * (offset[j] * drift[l] - offset[l] * drift[j]) +
      (a.angularMomentum?.[i] ?? 0) + (b.angularMomentum?.[i] ?? 0);
  }) as [number, number, number];
  keep.posX = com[0] + offset[0];
  keep.posY = com[1] + offset[1];
  keep.posZ = com[2] + offset[2];
  keep.velX = cv[0] + drift[0];
  keep.velY = cv[1] + drift[1];
  keep.velZ = cv[2] + drift[2];
  keep.radius = radius;
  keep.mass = M;
  keep.angularMomentum = spin;
  keep.colorTemp = mainSequenceTemperature(M);
  gone.active = false;
  gone.mass = 0;
  return true;
}
