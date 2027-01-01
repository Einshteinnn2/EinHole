/**
 * @law Algol, a semi-detached binary: masses 3.17 and 0.70, the light star fills its Roche lobe and
 *      feeds the heavy one. A star added near a star is bound to it only if its speed allows
 *      (relative energy below zero, that is below sqrt(2) times the circular speed).
 * Source: https://doi.org/10.1088/0004-637X/752/1/20 (Baron et al. 2012, the Algol triple system)
 * Source: https://doi.org/10.1086/160960 (Eggleton 1983, radii of Roche lobes)
 * Source: https://doi.org/10.1086/153614 (Lubow & Shu 1975, the gas stream of a semi-detached binary)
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
});

describe('Algol stream end', () => {
  // Lubow & Shu 1975: for q = 0.22 the stream from the inner Lagrange point passes about
  // 0.11 a from the heavy star's centre, inside its radius 0.205 a, so it hits the surface.
  it('lands on the heavy star and does not loop round the pair', () => {
    const { engine, heavy, light } = algol();
    const p = engine.particles, { fixedDt } = engine.config;
    const a = Math.hypot(heavy.posX - light.posX, heavy.posZ - light.posZ);
    const start = { heavy: heavy.mass, light: light.mass };
    // A pool slot is used again, so count parcel lives: a younger age is a new parcel.
    const age: number[] = [], strayed: boolean[] = [];
    let parcels = 0, far = 0;
    for (let i = 0; i < 40 / fixedDt; i++) {
      engine.step(fixedDt);
      for (let k = 0; k < p.count; k++) {
        if (!(p.flags[k] & PARTICLE_FLAG_ALIVE && p.flags[k] & PARTICLE_FLAG_TIDAL)) continue;
        // The inner Lagrange point is 0.65 a from the heavy star; calm gas never gets farther.
        if (age[k] === undefined || p.age[k] < age[k]) { parcels++; strayed[k] = false; }
        age[k] = p.age[k];
        if (!strayed[k] && Math.hypot(p.posX[k] - heavy.posX, p.posY[k] - heavy.posY, p.posZ[k] - heavy.posZ) > 0.75 * a) {
          strayed[k] = true;
          far++;
        }
      }
    }
    const lost = start.light - light.mass;
    expect(parcels).toBeGreaterThan(500);
    expect(lost).toBeGreaterThan(0.001);
    expect((heavy.mass - start.heavy) / lost).toBeGreaterThan(0.8);
    expect(far).toBeLessThan(0.02 * parcels);
  });
});

describe('gas that meets a surface', () => {
  it('gives its mass and momentum to a planet', () => {
    const engine = new PhysicsEngine();
    engine.reset(3);
    const planet = engine.addBody({ name: 'planet', kind: 'planet', mass: 0.1, radius: 0.35,
      posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0, colorTemp: 3000,
      diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 0, diskOuterMul: 0, spin: 0 })!;
    engine.initializeState();
    const p = engine.particles;
    p.setParticle(0, 0.3, 0, 0, -2, 0, 1, 3000, 0.01);
    engine.step(engine.config.fixedDt);
    engine.flushBulkDrift();
    expect(p.aliveCount).toBe(0);
    expect(planet.mass).toBeCloseTo(0.11, 6);
    expect(planet.mass * planet.velX).toBeCloseTo(-0.02, 3);
    expect(planet.mass * planet.velZ).toBeCloseTo(0.01, 3);
    expect(planet.radius).toBeCloseTo(0.35 * Math.cbrt(1.1), 6);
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
