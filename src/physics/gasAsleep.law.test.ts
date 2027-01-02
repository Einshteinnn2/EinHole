/**
 * Where the graphics card draws and counts the gas of a scene of holes only, the engine does not
 * step its own copy of the test gas: nobody sees it and it pulls nothing. The copy comes back
 * around the holes when the card leaves. The gas is test particles: the restricted problem, where
 * the bodies move the same with or without them.
 *
 * Source: https://doi.org/10.1086/151823 (Toomre & Toomre 1972, restricted three-body)
 * Source: https://doi.org/10.1086/160960 (Eggleton 1983, radii of Roche lobes)
 */
import { describe, expect, it } from 'vitest';
import { loadScenePreset } from '../scenes/presets.ts';
import { seedGas } from '../render/gas/seed.ts';
import { PhysicsEngine } from './engine.ts';
import { PARTICLE_FLAG_ALIVE } from './particlePool.ts';

const DT = 1 / 120;

function binary(cardGas = true) {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'binary', 2000);
  engine.config.enableAccretionFeed = true;
  engine.cardGas = cardGas;
  return engine;
}
const run = (engine: PhysicsEngine, steps: number) => { for (let k = 0; k < steps; k++) engine.step(DT); };
/** Parcels of both disks (near a hole) about that hole: position and velocity. */
const about = (engine: PhysicsEngine) => {
  const p = engine.particles;
  // Gas within a third of the separation of a hole: inside its Hill region.
  const [one, two] = engine.bodies, near = Math.hypot(one.posX - two.posX, one.posZ - two.posZ) / 3;
  const disk = Array.from({ length: p.count }, (_, i) => i).filter((i) =>
    engine.bodies.some((b) => Math.hypot(b.posX - p.posX[i], b.posZ - p.posZ[i]) < near));
  expect(disk.length).toBeGreaterThan(500);
  return disk.map((i) => {
    const pull = (b: { mass: number; posX: number; posY: number; posZ: number }) =>
      b.mass / ((b.posX - p.posX[i]) ** 2 + (b.posY - p.posY[i]) ** 2 + (b.posZ - p.posZ[i]) ** 2);
    const h = engine.bodies.reduce((a, b) => (pull(b) > pull(a) ? b : a));
    return [p.posX[i] - h.posX, p.posZ[i] - h.posZ, p.velX[i] - h.velX, p.velZ[i] - h.velZ];
  });
};

describe('The hidden copy of the card gas', () => {
  it('is not stepped, while the holes move on', () => {
    const engine = binary(), p = engine.particles, alive = p.aliveCount;
    const before = p.posX.slice(0, p.count), hole = engine.bodies[0].posX;
    run(engine, 240);
    expect(p.posX.slice(0, p.count)).toEqual(before);
    expect(engine.bodies[0].posX).not.toBe(hole);
    expect(p.aliveCount).toBe(alive);
    expect(engine.gasAsleep).toBe(true);
  });

  it('comes back around its holes when the card leaves, and is stepped again', () => {
    const engine = binary();
    engine.initializeState();
    const before = about(engine);
    run(engine, 240);
    engine.cardGas = false;
    engine.wakeGas();
    expect(engine.gasAsleep).toBe(false);
    expect(engine.particles.flags[0]).toBe(PARTICLE_FLAG_ALIVE);
    about(engine).forEach((now, i) => now.forEach((v, k) => expect(v).toBeCloseTo(before[i][k], 3)));
    const x = engine.particles.posX[0];
    run(engine, 30);
    expect(engine.particles.posX[0]).not.toBe(x);
  });

  it('moves the holes exactly as stepped test gas does', () => {
    const asleep = binary(), stepped = binary(false);
    run(asleep, 240);
    run(stepped, 240);
    expect(asleep.bodies.map((b) => [b.posX, b.posZ, b.velX, b.velZ, b.mass]))
      .toEqual(stepped.bodies.map((b) => [b.posX, b.posZ, b.velX, b.velZ, b.mass]));
  });

  // The ring lies outside both Roche lobes: it orbits the pair, not one hole.
  it('brings the ring back about the pair, not about one hole', () => {
    const engine = binary(), p = engine.particles;
    engine.initializeState();
    const ring = () => {
      const M = engine.bodies.reduce((a, b) => a + b.mass, 0);
      const mean = (f: 'posX' | 'posZ' | 'velX' | 'velZ') => engine.bodies.reduce((a, b) => a + b.mass * b[f], 0) / M;
      const c = [mean('posX'), mean('posZ'), mean('velX'), mean('velZ')];
      const out: number[] = [];
      for (let i = 0; i < p.count; i++) {
        const q = [p.posX[i] - c[0], p.posZ[i] - c[1], p.velX[i] - c[2], p.velZ[i] - c[3]];
        if (Math.hypot(q[0], q[1]) > 35) out.push(...q);
      }
      return out;
    };
    const before = ring();
    expect(before.length).toBeGreaterThan(400);
    run(engine, 600);
    engine.cardGas = false;
    engine.wakeGas();
    const after = ring();
    expect(after.length).toBe(before.length);
    expect(Math.max(...after.map((v, i) => Math.abs(v - before[i])))).toBeLessThan(1e-3);
  });

  it('keeps its orbits when a new body moves the frame', () => {
    const engine = binary();
    for (const b of engine.bodies) b.velX += 3;
    engine.initializeState();
    const before = about(engine);
    run(engine, 1);
    engine.recentre();
    engine.wakeGas();
    about(engine).forEach((now, i) => now.forEach((v, k) => expect(v).toBeCloseTo(before[i][k], 2)));
  });

  it('is counted from the mass that the card reports', () => {
    const engine = binary();
    run(engine, 2);
    const [h] = engine.bodies, mass = h.mass;
    const p = engine.particles;
    const parcel = p.mass.slice(0, p.count).reduce((a, b) => a + b, 0) / p.count;
    // Ten parcels of test gas, told half a parcel at a time.
    for (let k = 0; k < 20; k++) engine.gasFell(h.id, parcel / 2 + 1e-12, 0, 0, 0, 0);
    expect(h.absorbedCount).toBe(10);
    expect(engine.computeMetrics().absorbedTotal).toBe(10);
    expect(h.mass).toBe(mass);
  });

  it('is stepped where a star can take it, and where the card does not draw', () => {
    for (const engine of [binary(), binary(false)]) {
      if (engine.cardGas) engine.addBody({ kind: 'star', mass: 1, radius: 1, posX: 60, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0, spin: 0, colorTemp: 5800, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskOuterMul: 1 } as never);
      const x = engine.particles.posX[0];
      run(engine, 30);
      expect(engine.gasAsleep).toBe(false);
      expect(engine.particles.posX[0]).not.toBe(x);
    }
  });
});

// Seen through the reseed: a new hole, the particle slider and the timed parcels all start here.
it('gives the card real parcels when it seeds from a sleeping disk', () => {
  const engine = binary();
  engine.step(1 / 120);
  expect(engine.gasAsleep).toBe(true);
  const seed = seedGas(engine, 100, () => 0.5);
  expect(engine.gasAsleep).toBe(false);
  expect(seed.some((x) => x !== 0)).toBe(true);
});
