/**
 * @law Compression heats gas: for a monatomic gas T follows ρ^(2/3), and gas let go cools back.
 * Source: https://doi.org/10.1093/mnras/stv1290 (Tsukamoto et al. 2015, section 1: adiabatic gas has
 *         T ∝ ρ^(γ−1), γ = 5/3 for a monatomic gas). The 5 s cooling time far from bodies is our choice.
 * Source: https://doi.org/10.1086/320631 (Gammie 2001: a disk's cooling time t = β/Ω). β = 0.035 is our numerical choice.
 */
import { describe, expect, it } from 'vitest';
import { GasCollisions } from './collisions.ts';
import { PhysicsEngine } from './engine.ts';
import { createSeededRng } from './rng.ts';
import { addDiskAround, loadScenePreset } from '../scenes/presets.ts';
import { ParticlePool } from './particlePool.ts';

/** A cube of gas on a fine lattice, many parcels to a cell. */
function cube(side: number) {
  const n = side ** 3, p = new ParticlePool(n);
  const place = (size: number, shift = 0) => {
    for (let i = 0; i < n; i++) {
      p.posX[i] = size * (((i % side) + 0.5) / side - 0.5) + shift;
      p.posY[i] = size * ((((i / side | 0) % side) + 0.5) / side - 0.5);
      p.posZ[i] = size * (((i / side / side | 0) + 0.5) / side - 0.5);
    }
  };
  for (let i = 0; i < n; i++) p.setParticle(i, 0, 0, 0, 0, 0, 0, 4000, 1e-4);
  const centre = (side >> 1) * (1 + side + side * side);
  return { p, place, factor: () => p.squeeze[centre] };
}

describe('compression heat', () => {
  it('eight times denser gas is four times hotter, and cools back when let go', () => {
    const { p, place, factor } = cube(40), gas = new GasCollisions(p.capacity);
    place(14.4);
    gas.compress(p, 0);
    place(7.2);
    gas.compress(p, 0);
    expect(factor()).toBeGreaterThan(3.6);
    expect(factor()).toBeLessThan(4.4);
    place(14.4);
    gas.compress(p, 0);
    expect(factor()).toBeCloseTo(1, 1);
  });

  it('compressed gas radiates the heat away over the cooling time', () => {
    const { p, place, factor } = cube(40), gas = new GasCollisions(p.capacity);
    place(14.4);
    gas.compress(p, 0);
    place(7.2);
    gas.compress(p, 0);
    const hot = factor();
    gas.compress(p, 5);
    expect(factor()).toBeCloseTo(1 + (hot - 1) / Math.E, 1);
  });

  it('gas that only moves keeps its temperature', () => {
    const { p, place, factor } = cube(40), gas = new GasCollisions(p.capacity);
    place(14.4);
    gas.compress(p, 0);
    for (let k = 1; k <= 9; k++) {
      place(14.4, k * 0.1);
      gas.compress(p, 0);
      expect(Math.abs(factor() - 1)).toBeLessThan(0.05);
    }
  });
});

/** A cloud of 8000 parcels and no bodies, every parcel moving towards the centre at `rate` × distance. */
function cloud(rate: number, side = 20, size = 7.2) {
  const engine = new PhysicsEngine(), p = engine.particles;
  for (let i = 0; i < side ** 3; i++) {
    const [x, y, z] = [i % side, (i / side | 0) % side, i / side / side | 0].map((k) => size * ((k + 0.5) / side - 0.5));
    p.setParticle(i, x, y, z, -rate * x, -rate * y, -rate * z, 2800, 1e-4);
  }
  engine.initializeState();
  const centre = (side >> 1) * (1 + side + side * side);
  const run = (seconds: number) => {
    for (let i = 0; i < seconds / engine.config.fixedDt; i++) engine.step(engine.config.fixedDt);
  };
  return { engine, p, centre, run };
}

describe('compression heat in the running engine', () => {
  it('falling-together gas gets hotter than its speed alone makes it', () => {
    const { p, centre, run } = cloud(0.2);
    run(1.5);
    // The centre parcel barely moves, so its speed gives about 2800 K.
    expect(p.temp[centre]).toBeGreaterThan(3800);
  });

  it('a small cloud, measured in every step, heats too', () => {
    const { p, centre, run } = cloud(0.2, 6, 1.8);
    run(1.5);
    expect(p.temp[centre]).toBeGreaterThan(3600);
  });

  it('a hole added with its disk does not heat the gas that was there', () => {
    const engine = new PhysicsEngine(), p = engine.particles;
    loadScenePreset(engine, 'gargantua', 6000);
    const run = (steps: number) => {
      for (let i = 0; i < steps; i++) engine.step(engine.config.fixedDt);
    };
    run(240);
    const before = p.squeeze.slice(0, p.count);
    const hole = engine.addBody({
      name: 'second', kind: 'black_hole', mass: 10, radius: 1, posX: 20, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0,
      colorTemp: 6000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 3, diskOuterMul: 8, spin: 0,
    });
    if (!hole) throw new Error('no room for the hole');
    expect(addDiskAround(engine, hole, createSeededRng(1))).toBeGreaterThan(0);
    run(48);
    const jumped = before.filter((was, i) => p.squeeze[i] > 1.2 * was).length;
    expect(jumped).toBeLessThan(before.length / 100);
  });

  it('a calm disk is not heated by the noise of the density estimate', () => {
    const engine = new PhysicsEngine({ enableAccretionFeed: true }), p = engine.particles;
    loadScenePreset(engine, 'gargantua', 25000);
    engine.config.viscosityAlpha = 0.25;
    for (let i = 0; i < 5 / engine.config.fixedDt; i++) engine.step(engine.config.fixedDt);
    const shown = [...p.squeeze.subarray(0, p.count)].filter((_, i) => p.flags[i] & 1).sort((a, b) => a - b);
    const percentile = (share: number) => shown[Math.floor(share * (shown.length - 1))];
    expect(percentile(0.05)).toBeGreaterThan(0.9);
    expect(percentile(0.95)).toBeLessThan(1.1);
  });

  // At r = 15 and at r = 7, where the cooling time is shorter than the pause between density passes.
  it.each([[15, 12, 1.3], [7, 12, 1.15], [7, 23, 1.15]])('streams that hit each other at r = %d (%d³) still flash', (r, side, floor) => {
    const engine = new PhysicsEngine(), p = engine.particles, size = 2.7;
    engine.addBody({
      name: 'hole', kind: 'black_hole', mass: 25, radius: 2, posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0,
      colorTemp: 6000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 3, diskOuterMul: 8, spin: 0,
    });
    for (let i = 0; i < 2 * side ** 3; i++) {
      const k = i % side ** 3, way = i < side ** 3 ? 1 : -1;
      const [x, y, z] = [k % side, (k / side | 0) % side, k / side / side | 0].map((j) => size * ((j + 0.5) / side - 0.5));
      p.setParticle(i, r + x, y - way * 2, z, 0, way * 4, Math.sqrt(25 / r), 2800, 1e-4);
    }
    engine.initializeState();
    let peak = 0;
    for (let i = 0; i < 1 / engine.config.fixedDt; i++) {
      engine.step(engine.config.fixedDt);
      const shown = [...p.squeeze.subarray(0, p.count)].sort((a, b) => a - b);
      peak = Math.max(peak, shown[shown.length >> 1]);
    }
    // Two equal streams at most double the density: T × 2^(2/3) = 1.59, less what radiates.
    expect(peak).toBeGreaterThan(floor);
    expect(peak).toBeLessThan(1.59);
  });

  it('a new total mass is not a compression', () => {
    const { engine, p, centre, run } = cloud(0);
    run(0.2);
    engine.scaleGasMass(4);
    run(0.2);
    expect(p.squeeze[centre]).toBeCloseTo(1, 1);
  });

  it('a slot refilled after capture starts with no history', () => {
    const engine = new PhysicsEngine({ enableAccretionFeed: true }), p = engine.particles;
    engine.addBody({
      name: 'hole', kind: 'black_hole', mass: 10, radius: 1, posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0,
      colorTemp: 6000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 3, diskOuterMul: 8, spin: 0,
    });
    p.setParticle(0, 0.1, 0, 0, 0, 0, 0, 4000, 1e-4);
    engine.initializeState();
    p.density[0] = 100;
    p.compression[0] = p.squeeze[0] = 5;
    engine.step(engine.config.fixedDt);
    expect(Math.hypot(p.posX[0], p.posZ[0])).toBeGreaterThan(1);
    expect(p.squeeze[0]).toBe(1);
  });
});
