/**
 * @law Algol, a semi-detached binary: masses 3.17 and 0.70, the light star fills its Roche lobe and
 *      feeds the heavy one. A star added near a star is bound to it only if its speed allows
 *      (relative energy below zero, that is below sqrt(2) times the circular speed).
 * Source: https://doi.org/10.1088/0004-637X/752/1/20 (Baron et al. 2012, the Algol triple system)
 * Source: https://doi.org/10.1086/160960 (Eggleton 1983, radii of Roche lobes)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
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
  /** Relative energy per unit mass of a body placed `off` beside the heavy star with a drag. */
  function energy(off: number, drag: number) {
    const { engine, heavy } = algol();
    const x = heavy.posX, y = heavy.posY + off, z = heavy.posZ;
    const [vx, vy, vz] = engine.launchVelocity(x, y, z, drag, 0, 0);
    return ((vx - heavy.velX) ** 2 + (vy - heavy.velY) ** 2 + (vz - heavy.velZ) ** 2) / 2
      - engine.config.G * heavy.mass / off;
  }

  it('is bound after a tap or a gentle drag and free after a hard one', () => {
    expect(energy(1.6, 0)).toBeLessThan(0);
    expect(energy(1.6, 0.4)).toBeLessThan(0);
    expect(energy(1.6, 3)).toBeGreaterThan(0);
  });
});
