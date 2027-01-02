import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from '../../physics/engine.ts';
import { createSeededRng } from '../../physics/rng.ts';
import { PARTICLE_FLAG_TIDAL } from '../../physics/particlePool.ts';
import { loadScenePreset } from '../../scenes/presets.ts';
import { GAS_STRIDE, seedGas } from './seed.ts';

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
      const i = parents[Math.floor((k * parents.length) / 2000)];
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

  it.each(['tidal_collision', 'binary'] as const)('%s: a weak device with fewer parcels than the CPU keeps every disk', (id) => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, id, 50_000);
    const holes = engine.bodies.filter((h) => h.kind === 'black_hole');
    /** Share of the parcels that each hole pulls most. */
    const shares = (data: Float32Array) => holes.map((hole) => {
      let mine = 0;
      for (let k = 0; k < data.length; k += GAS_STRIDE) {
        const pull = holes.map((h) => h.mass / ((h.posX - data[k]) ** 2 + (h.posY - data[k + 1]) ** 2 + (h.posZ - data[k + 2]) ** 2));
        if (holes[pull.indexOf(Math.max(...pull))] === hole) mine++;
      }
      return mine / (data.length / GAS_STRIDE);
    });
    const all = shares(seedGas(engine, 200_000, createSeededRng(1)));
    shares(seedGas(engine, 75_000, createSeededRng(1))).forEach((share, i) => expect(share).toBeCloseTo(all[i], 1));
    shares(seedGas(engine, 25_000, createSeededRng(1))).forEach((share, i) => expect(share).toBeCloseTo(all[i], 1));
  });
});
