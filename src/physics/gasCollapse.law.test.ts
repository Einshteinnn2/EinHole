/**
 * @law A cold uniform gas sphere at rest falls under its own gravity and stays uniform:
 *      r/r0 = cos²β with β + sin(2β)/2 = t √(2GM/R³), for every shell.
 *      The collisions must not act on this linear flow.
 *      Reference: the closed form, equal to SciPy solve_ivp of r'' = −GM r0³/(R³ r²).
 * Source: https://doi.org/10.1086/148428 (Lin, Mestel & Shu 1965, collapse of a uniform spheroid)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';

const R = 10, M = 10;
const FREE_FALL = (Math.PI / 2) * Math.sqrt(R ** 3 / (2 * M));
/** [t / free fall, r / r0] */
const REFERENCE = [[0.3, 0.943412], [0.5, 0.836806], [0.7, 0.657614]] as const;

describe('gas self-gravity', () => {
  it('collapses a cold sphere as the exact solution', () => {
    const engine = new PhysicsEngine();
    engine.reset(5);
    const p = engine.particles;
    // A cubic lattice cut to a sphere: no clumps from chance.
    const spacing = 1, points: number[][] = [];
    for (let x = -R; x < R; x += spacing) for (let y = -R; y < R; y += spacing) for (let z = -R; z < R; z += spacing) {
      const q = [x + spacing / 2, y + spacing / 2, z + spacing / 2];
      if (Math.hypot(...q) <= R) points.push(q);
    }
    points.forEach(([x, y, z], i) => p.setParticle(i, x, y, z, 0, 0, 0, 3000, M / points.length));
    engine.initializeState();
    // Shells at these shares of the radius, away from the ragged surface.
    const shells = points.map((q, i) => ({ i, r0: Math.hypot(...q) })).filter(({ r0 }) => r0 > 0.3 * R && r0 < 0.8 * R);
    let time = 0;
    for (const [share, expected] of REFERENCE) {
      while (time < share * FREE_FALL) { engine.step(engine.config.fixedDt); time += engine.config.fixedDt; }
      engine.flushBulkDrift();
      const ratio = shells.reduce((sum, { i, r0 }) => sum + Math.hypot(p.posX[i], p.posY[i], p.posZ[i]) / r0, 0) / shells.length;
      console.log('collapse t/tff', share, 'r/r0 engine', ratio, 'exact', expected, 'parcels', points.length);
      // The direct pair sum on this lattice is 0.0033 from the exact solution at 0.7.
      expect(Math.abs(ratio - expected)).toBeLessThan(0.007);
    }
  }, 120_000);
});
