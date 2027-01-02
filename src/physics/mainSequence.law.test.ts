/**
 * @law The surface temperature of a main-sequence star follows from its mass.
 * Source: https://doi.org/10.1088/0067-0049/208/1/9
 * Pecaut & Mamajek 2013, table version 2022.04.16: mean mass and effective temperature of dwarfs.
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { createSeededRng } from './rng.ts';
import { mainSequenceTemperature } from './mainSequence.ts';
import { loadScenePreset, spawnInfallingStar } from '../scenes/presets.ts';

describe('temperature of a main-sequence star from its mass', () => {
  it('gives the table values: M0 orange, Sun, A0 white', () => {
    expect(mainSequenceTemperature(0.57)).toBeCloseTo(3850, 0);
    expect(mainSequenceTemperature(1)).toBeCloseTo(5770, 0);
    expect(mainSequenceTemperature(2.18)).toBeCloseTo(9700, 0);
    expect(mainSequenceTemperature(0.55)).toBeGreaterThan(3770);
    expect(mainSequenceTemperature(0.55)).toBeLessThan(3850);
    expect(mainSequenceTemperature(0.001)).toBe(2380);
    expect(mainSequenceTemperature(1000)).toBe(44900);
  });

  it('sets the star of the default scene and an infalling star', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', 2000);
    spawnInfallingStar(engine, createSeededRng(1));
    const stars = engine.bodies.filter((b) => b.kind === 'star');
    expect(stars.length).toBe(2);
    for (const s of stars) expect(s.colorTemp).toBeCloseTo(mainSequenceTemperature(s.mass), 6);
  });
});
