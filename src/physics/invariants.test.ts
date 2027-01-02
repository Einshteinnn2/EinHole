import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { ringdown } from './laws.ts';

/** Two bare holes on a bound, tight ellipse that gravitational waves will close. */
function pair() {
  const engine = new PhysicsEngine();
  engine.reset(1);
  engine.config.enableGravitationalWaves = true;
  const add = (mass: number, x: number, vz: number) => engine.addBody({
    name: 'h', kind: 'black_hole', mass, radius: 0, posX: x, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: vz,
    colorTemp: 6000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 2.6, diskOuterMul: 6, spin: 0.8,
  })!;
  const m1 = 16, m2 = 11, d = 7;
  const v = 0.8 * Math.sqrt((engine.config.G * (m1 + m2)) / d);
  add(m1, (-m2 * d) / (m1 + m2), (m2 * v) / (m1 + m2));
  add(m2, (m1 * d) / (m1 + m2), (-m1 * v) / (m1 + m2));
  engine.syncBlackHoleRadii();
  engine.initializeState();
  return engine;
}

/** Orbital energy, angular momentum about the spin axis, and linear momentum. */
function state(engine: PhysicsEngine) {
  const [a, b] = engine.bodies;
  const { G, softening } = engine.config;
  let E = 0, L = 0, px = 0, pz = 0;
  for (const h of [a, b]) {
    E += 0.5 * h.mass * (h.velX ** 2 + h.velY ** 2 + h.velZ ** 2);
    L += h.mass * (h.posZ * h.velX - h.posX * h.velZ);
    px += h.mass * h.velX;
    pz += h.mass * h.velZ;
  }
  const r = Math.hypot(a.posX - b.posX, a.posY - b.posY, a.posZ - b.posZ);
  E -= (G * a.mass * b.mass) / Math.sqrt(r * r + softening ** 2);
  return { E, L: Math.abs(L), p: Math.hypot(px, pz), r };
}

describe('laws of motion through a merger', () => {
  it('never creates orbital energy or angular momentum, and keeps linear momentum', () => {
    const engine = pair();
    const start = state(engine);
    let { E, L } = start, rise = 0, gain = 0, drift = 0;
    for (let i = 0; i < 120 * 600 && !engine.mergers; i++) {
      engine.step(engine.config.fixedDt);
      if (engine.mergers) break;
      if (i % 30) continue;
      const now = state(engine);
      rise = Math.max(rise, (now.E - E) / Math.abs(start.E));
      gain = Math.max(gain, (now.L - L) / start.L);
      drift = Math.max(drift, now.p);
      E = now.E;
      L = now.L;
    }
    expect(engine.mergers).toBe(1);
    expect(rise).toBeLessThan(2e-3);
    expect(gain).toBeLessThan(1e-4);
    expect(drift).toBeLessThan(1e-9);
  }, 60_000);

  it('radiates away a few percent of the mass, never gains any', () => {
    const engine = pair();
    for (let i = 0; i < 120 * 600 && !engine.mergers; i++) engine.step(engine.config.fixedDt);
    const left = engine.bodies.find((b) => b.active)!.mass;
    expect(left).toBeLessThan(27);
    expect(left).toBeGreaterThan(27 * (1 - 0.0572));
  }, 60_000);
});

describe('the new hole rings down', () => {
  // Schwarzschild fundamental quadrupole mode: M·ω = 0.3737, M/τ = 0.0890.
  it('oscillates at a pitch that falls with mass and then fades', () => {
    const rs = 2, c = 5, period = (2 * Math.PI * rs) / (2 * 0.37367 * c);
    expect(ringdown(rs, c, 0)).toBeCloseTo(1, 6);
    expect(ringdown(rs, c, period / 2)).toBeLessThan(0);
    expect(ringdown(2 * rs, c, period)).toBeCloseTo(-Math.exp(-period * c * 2 * 0.08896 / (2 * rs)), 3);
    expect(Math.abs(ringdown(rs, c, 6 * period))).toBeLessThan(0.02);
  });
});
