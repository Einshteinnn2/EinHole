/** The velocity a body gets when the user throws or taps it in. */
import { circularOrbitalSpeed } from './types.ts';
import type { MassiveBody, PhysicsConfig } from './types.ts';
import { rocheLobe } from './tides.ts';

/** A drag shorter than this share of the distance is a tap: a finger that trembles. */
const TAP_DRAG = 0.12;

/** Unit vector along the orbit that turns with the hole's disk. Null above its pole. */
function progradeTangent(hole: MassiveBody, rx: number, ry: number, rz: number): [number, number, number] | null {
  const tx = hole.diskNormalY * rz - hole.diskNormalZ * ry;
  const ty = hole.diskNormalZ * rx - hole.diskNormalX * rz;
  const tz = hole.diskNormalX * ry - hole.diskNormalY * rx;
  const length = Math.hypot(tx, ty, tz);
  if (length < 1e-6) return null;
  const k = (hole.spin >= 0 ? 1 : -1) / length;
  return [tx * k, ty * k, tz * k];
}

/**
 * Velocity of a thrown body. The drag sets speed in units of the circular
 * orbit: a drag half as long as the distance gives an orbit. A tap gives the
 * prograde circular orbit. Far outside a pair of holes the orbit is around both.
 */
export function launchVelocity(bodies: readonly MassiveBody[], config: PhysicsConfig,
  x: number, y: number, z: number, dx: number, dy: number, dz: number,
  holeMass = 0, bodyMass = 0): [number, number, number] {
  const holes = bodies.filter((b) => b.active && b.kind === 'black_hole');
  const gap = (h: MassiveBody) => Math.hypot(h.posX - x, h.posY - y, h.posZ - z);
  const stars = holeMass > 0 ? [] : bodies.filter((b) => b.active && b.kind === 'star' && b.mass > 0);
  const centres = holes.length ? holes : stars;
  if (!centres.length) return [dx * 0.22, dy * 0.22, dz * 0.22];
  const pull = (a: MassiveBody, h: MassiveBody) => (h.mass / gap(h) ** 2 > a.mass / gap(a) ** 2 ? h : a);
  // A star or planet placed inside a star's Roche lobe starts from that star's motion.
  const hosts = stars.filter((s) => [...holes, ...stars].every((o) => o === s ||
    gap(s) < rocheLobe(s.mass / o.mass) * Math.hypot(o.posX - s.posX, o.posY - s.posY, o.posZ - s.posZ)));
  const host = hosts.length ? hosts.reduce(pull) : undefined;
  const owner = host ?? centres.reduce(pull);
  const local = host !== undefined || centres.length === 1 || (holes.length > 0 && holes.every((h) => h === owner || gap(owner) <
    0.5 * Math.hypot(h.posX - owner.posX, h.posY - owner.posY, h.posZ - owner.posZ)));
  if (holeMass > 0) {
    // Inside one member's Hill sphere the new hole orbits that member.
    const orbit = tappedHoleOrbit(config, local ? [owner] : holes, x, y, z, Math.hypot(dx, dy, dz), holeMass);
    if (orbit) return orbit;
  }
  let mass = owner.mass;
  let c = [owner.posX, owner.posY, owner.posZ, owner.velX, owner.velY, owner.velZ];
  if (!local) {
    mass = centres.reduce((sum, h) => sum + h.mass, 0);
    c = [0, 1, 2, 3, 4, 5].map((k) => centres.reduce((sum, h) =>
      sum + h.mass / mass * [h.posX, h.posY, h.posZ, h.velX, h.velY, h.velZ][k], 0));
  }
  const r = Math.max(Math.hypot(c[0] - x, c[1] - y, c[2] - z), host?.radius ?? 1e-3);
  const drag = Math.hypot(dx, dy, dz);
  // A star or planet moves by the hole's Paczynski-Wiita pull; a hole orbits a hole by Newton's.
  // The body pulls its centre too: the relative orbit needs G (M + m), with the centre's own
  // horizon. A new hole's mass is handled by tappedHoleOrbit.
  const circular = circularOrbitalSpeed(mass, r, config.G, config.c,
    holeMass <= 0 && config.usePaczynskiWiita && !host && holes.length > 0, !host && holes.length > 0) *
    Math.sqrt(1 + (holeMass > 0 ? 0 : bodyMass) / mass);
  if (drag <= TAP_DRAG * r) {
    // A body left at rest has no angular momentum and falls straight in.
    const main = local ? owner : centres.reduce((a, h) => (h.mass > a.mass ? h : a));
    const t = progradeTangent(main, x - c[0], y - c[1], z - c[2]);
    if (t) return [c[3] + t[0] * circular, c[4] + t[1] * circular, c[5] + t[2] * circular];
  }
  const k = drag > 0 ? circular * Math.min(1.8, (2 * drag) / r) / drag : 0;
  return [c[3] + dx * k, c[4] + dy * k, c[5] + dz * k];
}

/**
 * A hole placed without a real drag starts on a prograde circle around the
 * others. A dive towards them would cut their disks below the innermost
 * stable orbit (Pichardo, Sparke & Aguilar 2005, eq. 6).
 * Null when the user's drag decides instead.
 */
function tappedHoleOrbit(config: PhysicsConfig, holes: readonly MassiveBody[], x: number, y: number, z: number,
  drag: number, holeMass: number): [number, number, number] | null {
  let mass = 0, cx = 0, cy = 0, cz = 0, vx = 0, vy = 0, vz = 0;
  for (const h of holes) {
    mass += h.mass;
    cx += h.mass * h.posX; cy += h.mass * h.posY; cz += h.mass * h.posZ;
    vx += h.mass * h.velX; vy += h.mass * h.velY; vz += h.mass * h.velZ;
  }
  const rx = x - cx / mass, ry = y - cy / mass, rz = z - cz / mass;
  const r = Math.hypot(rx, ry, rz);
  if (r < 1e-3 || drag > TAP_DRAG * r) return null;
  const main = holes.reduce((a, h) => (h.mass > a.mass ? h : a));
  const t = progradeTangent(main, rx, ry, rz);
  if (!t) return null;
  const speed = circularOrbitalSpeed(mass + holeMass, r, config.G, config.c, false, true);
  return [vx / mass + speed * t[0], vy / mass + speed * t[1], vz / mass + speed * t[2]];
}
