/**
 * Where the graphics card draws and counts the gas, the engine does not step its own copy. Gas with
 * mass pulls the bodies back: the card reports that momentum. Supplied gas is test particles: the
 * restricted problem, where the bodies move the same with or without them. The copy comes back
 * around the holes when the card leaves.
 *
 * Source: https://doi.org/10.1086/151823 (Toomre & Toomre 1972, restricted three-body)
 * Source: https://doi.org/10.1086/160960 (Eggleton 1983, radii of Roche lobes)
 * Source: https://doi.org/10.3847/1538-4357/ab2b40 (Chan et al. 2019, stream-disk collision: the
 * effect that is missing while torn gas flies past a hidden disk, which is not the disk on screen)
 */
import { describe, expect, it } from 'vitest';
import { loadScenePreset } from '../scenes/presets.ts';
import { seedGas } from '../render/gas/seed.ts';
import { PhysicsEngine } from './engine.ts';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL } from './particlePool.ts';
import { circularOrbitalSpeed } from './types.ts';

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

  // The copy is not the disk on screen, so torn gas must neither hit it nor wake it.
  it('lets torn gas fly as if the hidden disk were not there', () => {
    const scene = (hidden: boolean) => {
      const engine = binary(), p = engine.particles;
      run(engine, 2);
      const [h] = engine.bodies, torn: number[] = [];
      const { G, c, usePaczynskiWiita } = engine.config;
      const speed = circularOrbitalSpeed(h.mass, 8, G, c, usePaczynskiWiita, true);
      // A clump of torn gas that crosses the disk of one hole.
      for (let k = 0; k < 200; k++) {
        // New slots at the end: both scenes put the clump at the same places.
        const slot = p.count++;
        torn.push(slot);
        p.setParticle(slot, h.posX + 8 + (k % 10) * 0.05, h.posY, h.posZ + (k % 7) * 0.05,
          h.velX, h.velY, h.velZ + speed * (1 - (k % 20) * 0.02), 6000, 0.01, PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL);
      }
      if (!hidden) for (let i = 0; i < torn[0]; i++) { p.flags[i] = 0; p.aliveCount--; }
      engine.initializeState();
      run(engine, 240);
      const state = torn.map((i) => [p.flags[i], p.posX[i], p.posY[i], p.posZ[i], p.velX[i], p.velY[i], p.velZ[i]]);
      return { engine, state, bodies: engine.bodies.map((b) => [b.posX, b.posZ, b.velX, b.velZ, b.mass]) };
    };
    const over = scene(true), bare = scene(false);
    expect(over.engine.gasAsleep).toBe(true);
    expect(over.state.filter((t) => t[0] & PARTICLE_FLAG_TIDAL).length).toBeGreaterThan(100);
    expect(over.state).toEqual(bare.state);
    expect(over.bodies).toEqual(bare.bodies);
  });

  it('is stepped where the card does not draw', () => {
    const engine = binary(false), x = engine.particles.posX[1];
    run(engine, 30);
    expect(engine.gasAsleep).toBe(false);
    expect(engine.particles.posX[1]).not.toBe(x);
  });
});

/** The one-hole scene: a hole, a star and a disk whose gas has mass. */
function starScene() {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'gargantua', 2000);
  engine.cardGas = true;
  const hole = engine.bodies.find((b) => b.kind === 'black_hole')!;
  const star = engine.bodies.find((b) => b.kind === 'star')!;
  const p = engine.particles;
  const gasMass = () => p.flags.slice(0, p.count).reduce((sum, f, i) => sum + (f ? p.mass[i] : 0), 0);
  return { engine, hole, star, gasMass };
}

// The card moves the gas; momentum is conserved, so the bodies take back what the gas gets (Newton's third law).
describe('The disk beside a star, counted on the card', () => {
  it('is not stepped on the processor', () => {
    const { engine } = starScene(), p = engine.particles;
    const before = p.posX.slice(0, p.count);
    run(engine, 30);
    expect(engine.gasAsleep).toBe(true);
    expect(p.posX.slice(0, p.count)).toEqual(before);
  });

  it('pushes a hole and a star by the momentum that the card reports', () => {
    const { engine, hole, star } = starScene();
    run(engine, 2);
    for (const body of [hole, star]) {
      const { velX, velY, velZ } = body;
      engine.gasPush(body.id, 0.2 * body.mass, -0.1 * body.mass, 0.05 * body.mass);
      expect([body.velX - velX, body.velY - velY, body.velZ - velZ].map((v) => +v.toFixed(6))).toEqual([0.2, -0.1, 0.05]);
    }
  });

  it('takes no second push while the processor steps the gas itself', () => {
    const { engine, hole } = starScene();
    engine.cardGas = false;
    run(engine, 2);
    const velX = hole.velX;
    engine.gasPush(hole.id, 1, 0, 0);
    expect(hole.velX).toBe(velX);
  });

  it('gives the push of a hole that merged away to the heaviest hole', () => {
    const engine = binary();
    run(engine, 2);
    const [one, two] = [...engine.bodies].sort((a, b) => b.mass - a.mass);
    two.active = false;
    two.mass = 0;
    const velX = one.velX;
    engine.gasPush(two.id, one.mass * 0.1, 0, 0);
    expect(one.velX - velX).toBeCloseTo(0.1, 6);
  });

  // The card pushes the bodies; the processor copy that runs beside torn gas must not push them again.
  it('is the only disk push while torn gas keeps the processor stepping', () => {
    const { engine, hole } = starScene(), bare = starScene();
    for (const scene of [engine, bare.engine]) {
      scene.particles.setParticle(0, 60, 0, 0, 0, 0, 0, 5000, 0, PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL);
    }
    for (let i = 1; i < bare.engine.particles.count; i++) bare.engine.particles.mass[i] = 0;
    for (let i = 1; i < engine.particles.count; i++) engine.particles.mass[i] *= 50;
    run(engine, 10);
    run(bare.engine, 10);
    expect(engine.gasAsleep).toBe(false);
    expect(hole.velX).toBeCloseTo(bare.hole.velX, 9);
    expect(hole.velZ).toBeCloseTo(bare.hole.velZ, 9);
    const velX = hole.velX;
    engine.gasPush(hole.id, hole.mass * 0.1, 0, 0);
    expect(hole.velX - velX).toBeCloseTo(0.1, 6);
  });

  it('keeps the part of a taken parcel through a wake', () => {
    const { engine, hole } = starScene();
    const p = engine.particles, before = p.aliveCount, part = 0.4 * p.mass[0];
    run(engine, 2);
    for (let k = 0; k < 2; k++) {
      engine.gasFell(hole.id, part, part, 0, 0, 0);
      engine.wakeGas();
      run(engine, 1);
    }
    engine.cardGas = false;
    engine.wakeGas();
    expect(before - p.aliveCount).toBe(1);
  });

  it('comes back without the mass that the bodies took', () => {
    const { engine, hole, star, gasMass } = starScene();
    run(engine, 2);
    const before = gasMass(), holeMass = hole.mass, starMass = star.mass;
    engine.gasFell(hole.id, 0.01, 0.01, 0, 0, 0);
    engine.gasFell(star.id, 0.005, 0.005, 0, 0, 0);
    expect(hole.mass - holeMass + star.mass - starMass).toBeCloseTo(0.015, 6);
    engine.cardGas = false;
    engine.wakeGas();
    expect(before - gasMass()).toBeCloseTo(0.015, 3);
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
