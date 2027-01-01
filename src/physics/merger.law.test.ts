/**
 * @law Two holes move by their mutual gravity and by 2.5PN radiation reaction until their
 *      horizons touch, then they are one hole. No path is set. Touching (r = 2GM/c²) is inside
 *      the light ring (about 2.85 GM/c² for equal masses, in effective-one-body coordinates, so
 *      only indicative here). The 1PN and 2PN terms of Kidder are left out in engine and reference.
 *      Reference positions: SciPy solve_ivp DOP853 on the same two equations (Radau agrees).
 * Source: https://arxiv.org/abs/gr-qc/9506022 (Kidder 1995, relative motion to 2.5PN order)
 * Source: https://arxiv.org/abs/gr-qc/0001013 (Buonanno & Damour 2000, inspiral to plunge)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';

// Masses, time of contact (s), then [time, x, z] of the separation. Start: circular at r = 5.76.
const REFERENCE = [
  [12, 12, 20.979762, [[5.244941, -1.587482, 5.338361], [10.489881, -3.06812, -3.671967],
    [15.734822, 3.536274, 2.014836], [18.881786, -2.853384, 1.587095]]],
  [16, 8, 23.248454, [[5.812114, -2.641837, 4.86674], [11.624227, -0.980627, -4.649792],
    [17.436341, 1.264472, 3.923421], [20.923609, -2.888525, -1.466218]]],
] as const;

describe('two merging holes', () => {
  it.each(REFERENCE)('masses %d and %d follow the reference until contact', (m1, m2, contact, path) => {
    const engine = new PhysicsEngine({ enableGravitationalWaves: true, softening: 0 });
    engine.reset(1);
    const M = m1 + m2, touch = 2 * M / engine.config.c ** 2, r0 = 3 * touch, v = Math.sqrt(M / r0);
    const a = hole(engine, m1, (-r0 * m2) / M, (-v * m2) / M), b = hole(engine, m2, (r0 * m1) / M, (v * m1) / M);
    // Horizon radius 2GM/c², as for every hole the engine adds.
    for (const h of [a, b]) h.radius = 2 * h.mass / engine.config.c ** 2;
    engine.initializeState();
    const dt = engine.config.fixedDt;
    let step = 0, next = 0, worst = 0;
    while (!engine.mergers && step < 120 * 60) {
      engine.step(dt);
      step++;
      if (next < path.length && step === Math.round(path[next][0] / dt)) {
        const [t, x, z] = path[next++];
        // The sample time is off by at most half a step.
        const lag = t - step * dt;
        const dx = b.posX - a.posX + lag * (b.velX - a.velX), dz = b.posZ - a.posZ + lag * (b.velZ - a.velZ);
        worst = Math.max(worst, Math.hypot(dx - x, dz - z));
      }
    }
    console.log('merger', m1, m2, 'contact time, engine / reference', (step * dt) / contact, 'worst distance', worst);
    expect(next).toBe(path.length);
    // 1% of the separation and of the time: first-order radiation kick at 120 steps a second.
    expect(worst).toBeLessThan(0.01 * touch * 3);
    expect(Math.abs((step * dt) / contact - 1)).toBeLessThan(0.01);
  }, 60_000);
});
