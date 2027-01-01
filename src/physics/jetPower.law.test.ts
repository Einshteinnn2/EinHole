/**
 * @law A jet takes the spin energy of a black hole through the magnetic field that infalling gas
 *      brings (Blandford-Znajek): P = eta(a) * dM/dt * c^2. No infall or no spin, no jet.
 * Source: https://doi.org/10.1093/mnras/179.3.433 (Blandford & Znajek 1977)
 * Source: https://doi.org/10.1088/0004-637X/711/1/50 (Tchekhovskoy et al. 2010, P against Omega_H)
 * Source: https://doi.org/10.1111/j.1745-3933.2011.01147.x (Tchekhovskoy et al. 2011: eta about
 *         0.3 at a = 0.5 and 1.4 at a = 0.99 for a magnetically arrested disk)
 */
import { describe, expect, it } from 'vitest';
import { jetEfficiency, PhysicsEngine } from './engine.ts';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL } from './particlePool.ts';

function hole(spin: number) {
  const engine = new PhysicsEngine({ c: 40 });
  engine.reset(3);
  const bh = engine.addBody({ name: 'hole', kind: 'black_hole', mass: 20, radius: 1,
    posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0, colorTemp: 6000,
    diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 2.6, diskOuterMul: 8, spin })!;
  engine.initializeState();
  return { engine, bh };
}

/** Drops one parcel of `mass` into the hole in each step, for `seconds`. */
function feed(engine: PhysicsEngine, mass: number, seconds: number) {
  const p = engine.particles, { fixedDt } = engine.config;
  for (let i = 0; i < seconds / fixedDt; i++) {
    p.setParticle(0, 0.01, 0, 0, 0, 0, 0, 5000, mass);
    engine.step(fixedDt);
  }
}

describe('jet power', () => {
  it('follows the spin as the measured efficiencies do', () => {
    // The formula at a fixed flux, computed apart from the engine (scipy, 2027-01-01).
    expect(jetEfficiency(0.88) / jetEfficiency(0.5)).toBeCloseTo(5.094, 2);
    // The simulations measured 0.3 and 1.4; the formula with one flux value is within a factor 1.7.
    for (const [a, eta] of [[0.5, 0.3], [0.99, 1.4]]) {
      expect(jetEfficiency(a) / eta).toBeGreaterThan(1 / 1.7);
      expect(jetEfficiency(a) / eta).toBeLessThan(1.7);
    }
    expect(jetEfficiency(0)).toBe(0);
  });

  it('is zero while no gas falls in, and proportional to the inflow', () => {
    const { engine, bh } = hole(0.88);
    const { fixedDt, c } = engine.config;
    for (let i = 0; i < 2 / fixedDt; i++) engine.step(fixedDt);
    expect(engine.jetPower(bh.id)).toBe(0);
    feed(engine, 1e-5, 40);
    const rate = 1e-5 / fixedDt;
    expect(engine.jetPower(bh.id) / (jetEfficiency(0.88) * rate * c * c)).toBeCloseTo(1, 2);
    // The inflow stops: the jet dies.
    engine.particles.clear();
    for (let i = 0; i < 40 / fixedDt; i++) engine.step(fixedDt);
    expect(engine.jetPower(bh.id)).toBeLessThan(0.001 * jetEfficiency(0.88) * rate * c * c);
  });

  it('counts tidal debris that the engine drops into the hole', () => {
    const { engine, bh } = hole(0.88);
    const p = engine.particles, { fixedDt } = engine.config;
    p.setParticle(0, 30, 0, 0, 0, 0, 0, 5000, 1e-3, PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL);
    engine.initializeState();
    engine.retireDebris(-1);
    engine.step(fixedDt);
    expect(engine.jetPower(bh.id)).toBeGreaterThan(0);
  });

  it('survives a merger: the remnant keeps the inflow of both holes', () => {
    const { engine, bh } = hole(0.88);
    const { fixedDt } = engine.config;
    const other = engine.addBody({ ...bh, posX: 30, mass: bh.mass / 2 })!;
    engine.initializeState();
    const p = engine.particles;
    for (let i = 0; i < 20 / fixedDt; i++) {
      p.setParticle(0, other.posX + 0.01, other.posY, other.posZ, 0, 0, 0, 5000, 1e-5);
      engine.step(fixedDt);
    }
    const before = engine.jetPower(other.id);
    expect(before).toBeGreaterThan(0);
    Object.assign(other, { posX: bh.posX, posY: bh.posY, posZ: bh.posZ });
    engine.step(fixedDt);
    expect(engine.mergers).toBe(1);
    const left = [bh, other].find((b) => b.active)!;
    expect(engine.jetPower(left.id)).toBeGreaterThan(0.8 * before);
  });
});
