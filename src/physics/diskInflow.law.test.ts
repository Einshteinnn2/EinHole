/**
 * @law A thin accretion disk carries a steady inflow dM/dt = 3 pi nu Sigma, with the
 *      Shakura-Sunyaev viscosity nu = alpha c_s H. It feeds the jet from the first second;
 *      with no disk gas there is no inflow.
 * Source: https://doi.org/10.1146/annurev.aa.19.090181.001033 (Pringle 1981, Accretion discs)
 */
import { describe, expect, it } from 'vitest';
import { loadScenePreset } from '../scenes/presets.ts';
import { jetEfficiency, PhysicsEngine } from './engine.ts';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL } from './particlePool.ts';
import { circularOrbitalSpeed, DISK_ASPECT } from './types.ts';

describe('the inflow of a disk', () => {
  it('is 3 pi nu Sigma for an even disk outside the innermost stable orbit', () => {
    const engine = new PhysicsEngine({ viscosityAlpha: 0.25 });
    engine.reset(3);
    const bh = engine.addBody({ name: 'hole', kind: 'black_hole', mass: 25, radius: 2,
      posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0, colorTemp: 6000,
      diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 2.6, diskOuterMul: 9, spin: 0.88 })!;
    // Total mass 0.6 spread evenly over the area from r = 3 rs to 6 rs.
    const a = 6, b = 12, n = 6000;
    for (let i = 0; i < n; i++) {
      const r = Math.sqrt(a * a + (b * b - a * a) * (i + 0.5) / n), t = i * 2.399963;
      engine.particles.setParticle(i, r * Math.cos(t), 0, r * Math.sin(t), 0, 0, 0, 5000, 0.6 / n);
    }
    engine.initializeState();
    // 3 pi nu Sigma averaged from 3 rs to 6 rs, computed apart from the engine (scipy, 2027-01-01).
    const rate = 0.007264354;
    expect(engine.jetPower(bh.id) / (jetEfficiency(0.88) * rate * engine.config.c ** 2)).toBeCloseTo(1, 2);
    engine.particles.clear();
    for (let i = 0; i < 30; i++) engine.step(engine.config.fixedDt);
    expect(engine.jetPower(bh.id)).toBe(0);
  });

  it('counts the ring that the card measured where the card draws the gas', () => {
    const engine = new PhysicsEngine({ viscosityAlpha: 0.25 });
    engine.reset(3);
    const bh = engine.addBody({ name: 'hole', kind: 'black_hole', mass: 25, radius: 2,
      posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0, colorTemp: 6000,
      diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 2.6, diskOuterMul: 9, spin: 0.88 })!;
    const power = (rate: number) => jetEfficiency(0.88) * rate * engine.config.c ** 2;
    engine.cardGas = true;
    // The engine's own parcels are stale then: the card's sum of mass times orbital speed counts.
    engine.gasRing(bh.id, 0.5);
    // 3 pi nu Sigma of that ring: 1.5 alpha (H/r)^2 flux / (3 rs), with H/r = DISK_ASPECT.
    const rate = 1.5 * 0.25 * DISK_ASPECT ** 2 * 0.5 / 6;
    expect(engine.jetPower(bh.id) / power(rate)).toBeCloseTo(1, 6);
    engine.gasRing(bh.id, 0);
    expect(engine.jetPower(bh.id)).toBe(0);
    // Torn gas is not on the card: the engine's own sum of it joins the card's ring.
    engine.particles.setParticle(0, 8, 0, 0, 0, 0, 0, 5000, 0.1, PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL);
    for (let i = 0; i < 30; i++) engine.step(1e-9);
    const torn = 0.1 * circularOrbitalSpeed(25, 8, engine.config.G, engine.config.c, true, true);
    expect(engine.jetPower(bh.id) / power(1.5 * 0.25 * DISK_ASPECT ** 2 * torn / 6)).toBeCloseTo(1, 3);
    // New gas on the card voids its old ring.
    engine.gasRing(bh.id, 0.5);
    engine.gasReloaded();
    engine.particles.clear();
    for (let i = 0; i < 30; i++) engine.step(1e-9);
    expect(engine.jetPower(bh.id)).toBe(0);
  });

  it('lights the jet of the default scene from the first second, and not without its gas', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', 25000);
    engine.config.viscosityAlpha = 0.25;
    const bh = engine.bodies.find((body) => body.kind === 'black_hole')!;
    engine.step(engine.config.fixedDt);
    expect(engine.jetPower(bh.id)).toBeGreaterThan(0.01); // inflow is linear in disk mass
    for (let i = 0; i < engine.particles.count; i++) engine.particles.flags[i] &= ~PARTICLE_FLAG_ALIVE;
    for (let i = 0; i < 30; i++) engine.step(engine.config.fixedDt);
    expect(engine.jetPower(bh.id)).toBeLessThan(0.001);
  });
});
