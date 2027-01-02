/**
 * @law Roche overflow between two stars: a star fills its Roche lobe at
 *      R / a = 0.49 q^(2/3) / (0.6 q^(2/3) + ln(1 + q^(1/3))), q = donor / companion mass,
 *      and the gas it loses there leaves towards the companion.
 * Source: https://doi.org/10.1086/160960 (Eggleton 1983, radii of Roche lobes, 1% accurate)
 * Source: https://doi.org/10.1086/153614 (Lubow & Shu 1975, the gas stream of a semidetached binary)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';
import { disruptStars } from './disruption.ts';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL } from './particlePool.ts';
import { rocheLobe } from './tides.ts';

const LIGHT = 0.5, HEAVY = 2, A = 6;
const q = LIGHT / HEAVY;
const LOBE = A * 0.49 * q ** (2 / 3) / (0.6 * q ** (2 / 3) + Math.log(1 + q ** (1 / 3)));

/** Two stars on a circular orbit; the light one has `fill` of its Roche lobe radius. */
function binary(fill: number) {
  const engine = new PhysicsEngine({ c: 1000 });
  engine.reset(3);
  const speed = Math.sqrt(engine.config.G * (LIGHT + HEAVY) / A);
  const star = (name: string, mass: number, radius: number, x: number, vz: number) => engine.addBody({
    name, kind: 'star', mass, radius, posX: x, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: vz,
    colorTemp: 6000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 0, diskOuterMul: 0, spin: 0,
  })!;
  const heavy = star('heavy', HEAVY, 0.5, -A * LIGHT / (LIGHT + HEAVY), -speed * LIGHT / (LIGHT + HEAVY));
  const light = star('light', LIGHT, fill * LOBE, A * HEAVY / (LIGHT + HEAVY), speed * HEAVY / (LIGHT + HEAVY));
  engine.initializeState();
  return { engine, heavy, light };
}

describe('Roche lobe radius', () => {
  it('is 0.379 of the separation for two equal masses', () => {
    expect(rocheLobe(1)).toBeCloseTo(0.3789, 4);
  });
});

describe('Roche overflow between stars', () => {
  it('starts when the light star overfills its lobe by 2%, not 2% below', () => {
    for (const [fill, loses] of [[0.98, false], [1.02, true]] as const) {
      const { engine, light } = binary(fill);
      engine.step(engine.config.fixedDt);
      expect(light.mass < LIGHT).toBe(loses);
    }
  });

  it('moves the lost gas over to the heavy star', () => {
    const { engine, heavy } = binary(1.1);
    const p = engine.particles, { fixedDt } = engine.config;
    const reached = new Set<number>();
    for (let i = 0; i < 20 / fixedDt; i++) {
      engine.step(fixedDt);
      for (let k = 0; k < p.count; k++) {
        if (!(p.flags[k] & PARTICLE_FLAG_ALIVE && p.flags[k] & PARTICLE_FLAG_TIDAL)) continue;
        if (Math.hypot(p.posX[k] - heavy.posX, p.posY[k] - heavy.posY, p.posZ[k] - heavy.posZ) < A / 2) reached.add(k);
      }
    }
    // Gas that left at rest in the rotating frame falls from a - R = 4.2 to a periapsis near 1.2
    // in half an orbit of that ellipse, about 10 s. So judge only parcels older than 12 s.
    let old = 0, over = 0;
    for (let k = 0; k < p.count; k++) {
      if (!(p.flags[k] & PARTICLE_FLAG_ALIVE && p.flags[k] & PARTICLE_FLAG_TIDAL) || p.age[k] < 12) continue;
      old++;
      if (reached.has(k)) over++;
    }
    expect(old).toBeGreaterThan(0);
    expect(over / old).toBeGreaterThan(0.8);
  });
});

describe('Roche overflow bookkeeping', () => {
  it('keeps the total momentum while gas leaves the star', () => {
    const { engine, heavy, light } = binary(1.1);
    const p = engine.particles, { fixedDt } = engine.config;
    const momentum = () => {
      let x = 0, z = 0;
      for (const b of [heavy, light]) { x += b.mass * b.velX; z += b.mass * b.velZ; }
      for (let k = 0; k < p.count; k++) {
        if (p.flags[k] & PARTICLE_FLAG_ALIVE) { x += p.mass[k] * p.velX[k]; z += p.mass[k] * p.velZ[k]; }
      }
      return [x, z];
    };
    for (let i = 0; i < 10 / fixedDt; i++) engine.step(fixedDt);
    engine.flushBulkDrift();
    const [x, z] = momentum();
    expect(LIGHT - light.mass).toBeGreaterThan(0.005);
    // The momentum the lost gas carries is about 0.01 * 0.5; allow 2% of that.
    expect(Math.hypot(x, z)).toBeLessThan(1e-4);
  });

  it('leaves a star to the hole that strips it, however close another body is', () => {
    for (const [holeAt, planetAt] of [[8, 1], [100, 10]]) {
      const engine = new PhysicsEngine({ usePaczynskiWiita: false, c: 1000 });
      engine.reset(3);
      const bh = hole(engine, 64, holeAt, 0);
      const star = engine.addBody({ ...bh, name: 'star', kind: 'star', mass: 1, radius: 1, posX: 0 })!;
      engine.addBody({ ...bh, name: 'planet', kind: 'planet', mass: 0.001, radius: 0.1, posX: -planetAt });
      expect(engine.tidalField(star)!.source).toBe(bh);
    }
  });
});

describe('the overflow law without an engine step', () => {
  it('keeps the mass and the momentum of the donor and its lost gas', () => {
    const { engine, light } = binary(1.1);
    const { bodies, config, particles } = engine;
    const momentum = () => [light.velX * light.mass, light.velZ * light.mass];
    const before = momentum(), tidal: number[] = [];
    disruptStars(1, { bodies, config, particles, rng: () => 0.5, tidal, unmeasured: new Map() });
    expect(tidal.length).toBeGreaterThan(0);
    const after = momentum();
    let shed = 0;
    for (const i of tidal) {
      shed += particles.mass[i];
      after[0] += particles.velX[i] * particles.mass[i];
      after[1] += particles.velZ[i] * particles.mass[i];
    }
    expect(light.mass + shed).toBeCloseTo(LIGHT, 5);
    expect(after[0]).toBeCloseTo(before[0], 4);
    expect(after[1]).toBeCloseTo(before[1], 4);
  });
});
