/**
 * @law A hole in a binary keeps its mini-disk over many of the disk's own orbits: the disk drains
 *      on its viscous time, which is long against the orbit. The reference sets up the disks as
 *      test gas (no self-gravity, the disk does not move the holes) with h/r = 0.1.
 *      The independent reference here is gravity alone: test particles, the same starting state,
 *      holes on their fixed circle. Viscosity and gas forces may drain a little more, not a lot.
 * Source: https://doi.org/10.1093/mnras/stt1787 (D'Orazio, Haiman & MacFadyen 2013: self-gravity
 *         of the disk neglected, disk mass far below the binary mass)
 * Source: https://doi.org/10.1088/0004-637X/783/2/134 (Farris et al. 2014: mini-disks with
 *         h/r = 0.1 are persistent, they drain on the viscous time)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { loadScenePreset } from '../scenes/presets.ts';

const SECONDS = 30;
/** Share of the gravity-only reference that the engine gas must keep. Our choice. */
const KEPT = 0.85;

describe('Mini-disks of a binary', () => {
  it('stay at their holes as long as gravity alone keeps them', { timeout: 240_000 }, () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'binary', 10_000);
    // What the app sets for this scene; the external supply is off, so nothing refills the disks.
    Object.assign(engine.config, { viscosityAlpha: 0.08, enableAccretionFeed: false });
    const p = engine.particles, holes = engine.bodies.slice(0, 2);
    const [one, two] = holes;
    const { G, c } = engine.config;
    const a = Math.hypot(two.posX - one.posX, two.posZ - one.posZ);
    const reach = 0.45 * a;

    // The mini-disks: every parcel that starts within the tidal radius, 0.3 a, of a hole.
    const disk: { i: number; k: number }[] = [];
    for (let i = 0; i < p.count; i++) {
      holes.forEach((h, k) => {
        if (Math.hypot(p.posX[i] - h.posX, p.posY[i] - h.posY, p.posZ[i] - h.posZ) < 0.3 * a) disk.push({ i, k });
      });
    }
    expect(disk.length).toBeGreaterThan(p.count * 0.4);

    // Reference: leapfrog in the Paczynski-Wiita field of two holes on a circle.
    const total = one.mass + two.mass;
    const omega = Math.sqrt((G * total) / a ** 3);
    const start = holes.map((h) => ({ x: h.posX, z: h.posZ, m: h.mass, rs: (2 * G * h.mass) / c ** 2 }));
    const at = (t: number) => start.map((s) => ({
      ...s,
      x: s.x * Math.cos(omega * t) - s.z * Math.sin(omega * t),
      z: s.x * Math.sin(omega * t) + s.z * Math.cos(omega * t),
    }));
    let kept = 0;
    const dt = 0.01;
    for (const { i, k } of disk) {
      let x = p.posX[i], y = p.posY[i], z = p.posZ[i], vx = p.velX[i], vy = p.velY[i], vz = p.velZ[i];
      let alive = true;
      const kick = (t: number, h: number) => {
        for (const s of at(t)) {
          const dx = x - s.x, dz = z - s.z, r = Math.hypot(dx, y, dz);
          if (r <= 2 * s.rs) alive = false;
          const f = (h * G * s.m) / (r * Math.max(r - s.rs, 0.05 * s.rs) ** 2);
          vx -= f * dx; vy -= f * y; vz -= f * dz;
        }
      };
      for (let n = 0; n < SECONDS / dt && alive; n++) {
        kick(n * dt, dt / 2);
        x += vx * dt; y += vy * dt; z += vz * dt;
        kick((n + 1) * dt, dt / 2);
      }
      const h = at(SECONDS)[k];
      if (alive && Math.hypot(x - h.x, y, z - h.z) < reach) kept++;
    }

    for (let step = 0; step < SECONDS * 120; step++) engine.step(1 / 120);
    let stayed = 0;
    for (const { i, k } of disk) {
      const h = holes[k];
      if (p.flags[i] & 1 && Math.hypot(p.posX[i] - h.posX, p.posY[i] - h.posY, p.posZ[i] - h.posZ) < reach) stayed++;
    }
    console.log(`reference ${(kept / disk.length).toFixed(3)} engine ${(stayed / disk.length).toFixed(3)}`);
    expect(stayed / disk.length).toBeGreaterThan(KEPT * (kept / disk.length));
  });
});
