import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from '../physics/engine.ts';
import { createSeededRng } from '../physics/rng.ts';
import type { PhysicsConfig } from '../physics/types.ts';
import { loadScenePreset, spawnInfallingStar, type ScenePresetId } from '../scenes/presets.ts';

/** Every body and every thousandth parcel after a run of a scene. */
function after(scene: ScenePresetId, config: Partial<PhysicsConfig>, steps: number): number[] {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, scene, 2000);
  engine.config.enableAccretionFeed = true;
  engine.config.viscosityAlpha = 0.25;
  Object.assign(engine.config, config);
  engine.initializeState();
  if (scene === 'gargantua') spawnInfallingStar(engine, createSeededRng(3));
  for (let i = 0; i < steps; i++) engine.step(engine.config.fixedDt * 4);
  const p = engine.particles;
  return [engine.bodies.filter((b) => b.active).length, p.aliveCount,
    ...engine.bodies.flatMap((b) => [b.posX, b.posZ, b.mass]),
    ...Array.from({ length: 20 }, (_, i) => p.posX[i * 97]), ...Array.from({ length: 20 }, (_, i) => p.posZ[i * 97])];
}

describe('every physics setting changes the run', () => {
  const cases: [string, ScenePresetId, Partial<PhysicsConfig>, number][] = [
    ['G', 'gargantua', { G: 2 }, 50],
    ['pseudo-Newtonian pull', 'gargantua', { usePaczynskiWiita: false }, 50],
    ['viscosity', 'gargantua', { viscosityAlpha: 1 }, 200],
    ['disk feed', 'gargantua', { enableAccretionFeed: false }, 600],
    ['tidal disruption', 'gargantua', { enableTidalDisruption: false }, 3000],
    ['gravitational waves', 'binary', { enableGravitationalWaves: false }, 600],
  ];

  it.each(cases)('%s', (_, scene, config, steps) => {
    const base = after(scene, {}, steps);
    // Same scene, same run: a difference below is the setting's.
    expect(after(scene, {}, steps)).toEqual(base);
    expect(after(scene, config, steps)).not.toEqual(base);
  }, 120_000);
});
