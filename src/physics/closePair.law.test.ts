/**
 * @law Algol, a semi-detached binary: masses 3.17 and 0.70, the light star fills its Roche lobe and
 *      feeds the heavy one. A star added near a star is bound to it only if its speed allows
 *      (relative energy below zero, that is below sqrt(2) times the circular speed).
 * Source: https://doi.org/10.1088/0004-637X/752/1/20 (Baron et al. 2012, the Algol triple system)
 * Source: https://doi.org/10.1086/160960 (Eggleton 1983, radii of Roche lobes)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import type { MassiveBody as Body } from './types.ts';
import { loadScenePreset } from '../scenes/presets.ts';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL } from './particlePool.ts';

function algol() {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'algol');
  const [heavy, light] = engine.bodies;
  return { engine, heavy, light };
}

describe('Algol scene', () => {
  it('holds a light star that just fills its lobe beside the heavy one', () => {
    const { heavy, light } = algol();
    expect(light.mass / heavy.mass).toBeCloseTo(0.70 / 3.17, 3);
    const a = Math.hypot(heavy.posX - light.posX, heavy.posZ - light.posZ);
    // Eggleton's lobe for q = 0.2208 is 0.2587 a; Algol B measures 0.26 a.
    expect(light.radius / a).toBeGreaterThan(0.2587);
    expect(light.radius / a).toBeLessThan(0.2665);
    expect(heavy.radius / a).toBeCloseTo(2.73 / 13.3, 2);
  });

  it('sends a stream of gas from the light star to the heavy one', () => {
    const { engine, heavy, light } = algol();
    const p = engine.particles, { fixedDt } = engine.config;
    const a = Math.hypot(heavy.posX - light.posX, heavy.posZ - light.posZ);
    const reached = new Set<number>();
    for (let i = 0; i < 25 / fixedDt; i++) {
      engine.step(fixedDt);
      for (let k = 0; k < p.count; k++) {
        if (!(p.flags[k] & PARTICLE_FLAG_ALIVE && p.flags[k] & PARTICLE_FLAG_TIDAL)) continue;
        if (Math.hypot(p.posX[k] - heavy.posX, p.posY[k] - heavy.posY, p.posZ[k] - heavy.posZ) < a / 2) reached.add(k);
      }
    }
    let old = 0, over = 0;
    for (let k = 0; k < p.count; k++) {
      if (!(p.flags[k] & PARTICLE_FLAG_ALIVE) || p.age[k] < 12) continue;
      old++;
      if (reached.has(k)) over++;
    }
    expect(old).toBeGreaterThan(200);
    expect(over / old).toBeGreaterThan(0.8);
  });
});

describe('a star added near a star', () => {
  type V = [number, number, number];
  /** Relative energy and angular momentum about `centre` of a body placed at `at` with a drag. */
  function orbit(at: (a: Body, b: Body) => V, centre: 'heavy' | 'pair', drag = 0) {
    const { engine, heavy, light } = algol();
    const total = heavy.mass + light.mass;
    const c = (k: 'posX' | 'posY' | 'posZ' | 'velX' | 'velY' | 'velZ') => centre === 'heavy' ? heavy[k]
      : (heavy.mass * heavy[k] + light.mass * light[k]) / total;
    const [x, y, z] = at(heavy, light);
    const [vx, vy, vz] = engine.launchVelocity(x, y, z, 0, 0, drag);
    const rx = x - c('posX'), ry = y - c('posY'), rz = z - c('posZ');
    const ux = vx - c('velX'), uy = vy - c('velY'), uz = vz - c('velZ');
    const gm = engine.config.G * (centre === 'heavy' ? heavy.mass : total);
    const energy = (ux * ux + uy * uy + uz * uz) / 2 - gm / Math.hypot(rx, ry, rz);
    // The binary turns with r x v along -y, so a prograde orbit has the same sign.
    return { energy, spin: rz * ux - rx * uz, circular: -gm / (2 * Math.hypot(rx, ry, rz)) };
  }
  const near = (a: Body): V => [a.posX - 1.6, a.posY, a.posZ];
  const far = (): V => [20, 0, 3];

  it('orbits the heavy star inside its lobe, the way the binary turns', () => {
    const tap = orbit(near, 'heavy');
    expect(tap.energy / tap.circular).toBeCloseTo(1, 2);
    expect(tap.spin).toBeLessThan(0);
    expect(orbit(near, 'heavy', 0.4).energy).toBeLessThan(0);
    expect(orbit(near, 'heavy', 3).energy).toBeGreaterThan(0);
  });

  it('orbits the pair as a whole far from both stars', () => {
    const tap = orbit(far, 'pair');
    expect(tap.energy / tap.circular).toBeCloseTo(1, 2);
    expect(tap.spin).toBeLessThan(0);
  });

  it('does not give the heavy star to a body beside the light one', () => {
    const tap = orbit((_, b) => [b.posX + 1.4, b.posY, b.posZ], 'pair');
    expect(tap.energy / tap.circular).toBeCloseTo(1, 2);
  });
});
