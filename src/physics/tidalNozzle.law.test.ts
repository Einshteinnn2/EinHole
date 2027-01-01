import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { PARTICLE_FLAG_ALIVE } from './particlePool.ts';
import type { MassiveBody } from './types.ts';

/**
 * Source: https://doi.org/10.1086/153614 (Lubow & Shu 1975: gas leaves through a nozzle at L1)
 * The nozzle's radius follows from the tidal potential alone, computed here without
 * the engine: Phi = -Gm/r - T (2x² - y² - z²) / 2, T = GM/d³.
 */
function nozzleRadius(overfill: number): number {
  const phi = (x: number, y: number) => -1 / Math.hypot(x, y) - (2 * x * x - y * y) / 2;
  const saddle = Math.cbrt(1 / 2); // Gm = T = 1
  // Gas that reaches `overfill` past the saddle sits this far above its potential.
  const surface = 2 * phi(saddle, 0) - phi(saddle * (1 + overfill), 0);
  let low = 0, high = saddle;
  for (let i = 0; i < 60; i++) {
    const middle = (low + high) / 2;
    if (phi(saddle, middle) < surface) low = middle;
    else high = middle;
  }
  return low / saddle;
}

describe('tidal nozzle', () => {
  it('opens to the width that the tidal potential gives for the overfill', () => {
    expect(nozzleRadius(0.01) / 0.01).toBeCloseTo(Math.SQRT2, 1);
    // The star just fills its lobe at the Roche limit, so at distance d the lobe
    // is d / roche of the star, and gas reaches roche / d - 1 past the saddle.
    for (const depth of [0.95, 0.85, 0.7]) {
    let widest = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const engine = new PhysicsEngine();
      engine.reset(seed);
      const body = (partial: Partial<MassiveBody>) => engine.addBody({
        name: 'b', kind: 'star', mass: 1, radius: 1, colorTemp: 5800, posX: 0, posY: 0, posZ: 0,
        velX: 0, velY: 0, velZ: 0, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0,
        diskInnerMul: 0, diskOuterMul: 0, spin: 0, ...partial,
      } as MassiveBody);
      body({ kind: 'black_hole', mass: 64, radius: 0.1 });
      const roche = 2.44 * Math.cbrt(64);
      body({ posX: roche * depth });
      engine.initializeState();
      engine.step(engine.config.fixedDt);
      const star = engine.bodies[1];
      const tide = engine.tidalField(star)!;
      const p = engine.particles;
      const i = [...Array(p.count).keys()].find((k) => p.flags[k] & PARTICLE_FLAG_ALIVE)!;
      const offset = [p.posX[i] - star.posX, p.posY[i] - star.posY, p.posZ[i] - star.posZ];
      const along = offset[0] * tide.x + offset[1] * tide.y + offset[2] * tide.z;
      const across = Math.hypot(offset[0] - along * tide.x, offset[1] - along * tide.y, offset[2] - along * tide.z);
      const lobe = tide.distance / tide.roche;
      widest = Math.max(widest, across / star.radius / (nozzleRadius(1 / lobe - 1) * lobe));
    }
    // Parcels fill the nozzle and none leaves outside it.
    expect(widest).toBeGreaterThan(0.85);
    expect(widest).toBeLessThan(1.15);
    }
  });
});
