/**
 * @law A star that is still whole cannot be longer than its shape at Roche contact. For a
 *      convective star (polytrope n = 3/2, small mass ratio) Table 1 gives the semi-axes
 *      5.606 and 5.080 along the tide, 3.612 and 3.290 across it: length to width 1.55.
 * Source: https://doi.org/10.3847/1538-4357/ac978e (Antonetti & Goodman 2022)
 * Source: https://doi.org/10.1086/191822 (Lai, Rasio & Shapiro 1993, compressible ellipsoids)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { loadScenePreset } from '../scenes/presets.ts';
import { dive } from './law.fixture.ts';

const CONTACT = ((5.606 + 5.080) / 2) / ((3.612 + 3.290) / 2);

describe('shape of a whole star in a tide', () => {
  it('is never longer than at Roche contact on a diving orbit in the default scene', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua');
    dive(engine);
    engine.initializeState();
    const star = engine.bodies.find((b) => b.kind === 'star')!;
    let longest = 1, lost = 0;
    const mass = star.mass;
    for (let i = 0; i < 12 / engine.config.fixedDt; i++) {
      const field = engine.tidalField(star);
      // The renderer squeezes both short axes by 1/sqrt(stretch), so length/width = stretch^1.5.
      if (field) longest = Math.max(longest, field.stretch ** 1.5);
      engine.step(engine.config.fixedDt);
      if (star.active) lost = mass - star.mass;
    }
    expect(longest).toBeLessThanOrEqual(CONTACT * 1.001);
    expect(longest).toBeGreaterThan(CONTACT * 0.97);
    // Past that shape it loses mass and then breaks up.
    expect(lost).toBeGreaterThan(0);
    expect(star.active).toBe(false);
  });
});
