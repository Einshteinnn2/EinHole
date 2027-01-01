import { describe, expect, it } from 'vitest';
import { createSeededRng, PhysicsEngine } from '../../physics/engine.ts';
import { PARTICLE_FLAG_TIDAL } from '../../physics/particlePool.ts';
import { loadScenePreset } from '../../scenes/presets.ts';
import { GAS_STRIDE, nextGasCount, seedGas } from './seed.ts';

describe('gas seeding for the GPU', () => {
  it('every child keeps the orbit of its parent parcel', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'tidal_collision', 500);
    const p = engine.particles;
    p.flags[3] |= PARTICLE_FLAG_TIDAL;
    const parents = [...Array(p.count).keys()].filter((i) => p.flags[i] && !(p.flags[i] & PARTICLE_FLAG_TIDAL));
    const out = seedGas(engine, 2000, createSeededRng(1));
    const owner = (x: number, y: number, z: number) => engine.bodies.reduce((a, h) =>
      h.mass / ((h.posX - x) ** 2 + (h.posY - y) ** 2 + (h.posZ - z) ** 2) >
      a.mass / ((a.posX - x) ** 2 + (a.posY - y) ** 2 + (a.posZ - z) ** 2) ? h : a);
    let moved = 0;
    for (let k = 0; k < 2000; k++) {
      const i = parents[k % parents.length];
      const h = owner(p.posX[i], p.posY[i], p.posZ[i]);
      const [x, y, z, alive, vx, vy, vz] = out.subarray(k * GAS_STRIDE, k * GAS_STRIDE + 7);
      expect(alive).toBe(1);
      expect(Math.hypot(x - h.posX, y - h.posY, z - h.posZ))
        .toBeCloseTo(Math.hypot(p.posX[i] - h.posX, p.posY[i] - h.posY, p.posZ[i] - h.posZ), 3);
      expect(Math.hypot(vx - h.velX, vy - h.velY, vz - h.velZ))
        .toBeCloseTo(Math.hypot(p.velX[i] - h.velX, p.velY[i] - h.velY, p.velZ[i] - h.velZ), 3);
      if (Math.hypot(x - p.posX[i], z - p.posZ[i]) > 0.05) moved++;
    }
    expect(moved).toBeGreaterThan(1000);
  });

  it('keeps the GPU gas only where the device holds 30 frames a second', () => {
    expect(nextGasCount(100_000, 45)).toBe(100_000);
    // A display capped at 30 Hz measures a little under 30.
    expect(nextGasCount(100_000, 29.4)).toBe(100_000);
    expect(nextGasCount(200_000, 24)).toBe(100_000);
    expect(nextGasCount(100_000, 24)).toBe(50_000);
    expect(nextGasCount(50_000, 24)).toBe(0);
  });
});
