/**
 * @law Two stars that touch at a low speed merge. The merger sheds the mass share of the SPH fit,
 *      and the remnant plus the shed gas keep the momentum and the angular momentum of the pair.
 *      A pass is captured only if its periastron is inside r_cap = A (R1+R2) (0.112 / u)^eta with
 *      u = v_inf / v_esc, eta = 0.18 + sqrt(u / 5.65), A = 0.95 (M / 5 Msun)^0.064.
 * Source: https://arxiv.org/abs/2511.01811 (Rose et al., eq. 1: the capture fit of Lai et al.,
 *         checked against their SPH runs; all bound collision products merge)
 * Source: https://doi.org/10.1086/172946 (Lai, Rasio & Shapiro 1993: the original fit)
 * Source: https://doi.org/10.1086/339060 (Lombardi et al. 2002: mass loss fit,
 *         eq. 1; its SPH run of two equal n = 3 polytropes head-on lost 6.4 %)
 * Reference: radii of 50 % and 86 % of the mass of an n = 3 polytrope, 0.2833 R and 0.4652 R,
 *      from the Lane-Emden equation solved apart from the engine. Capture radius of the pairs
 *      below, computed apart from the engine: at speed 0.6 (u = 0.72) r_cap = 1.18, periastron
 *      0.23 for offset 1 and 1.73 for offset 3 (the stars touch at 3.66).
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';
import { collideStars } from './starCollision.ts';
import type { MassiveBody } from './types.ts';
import { MERGER_EJECTA, PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL } from './particlePool.ts';

const R = 1.83, M = 1.5;

function pair(speed: number, offset: number, seconds = 60) {
  const e = new PhysicsEngine();
  e.reset();
  for (const s of [-1, 1]) {
    e.addBody({
      name: `star ${s}`, kind: 'star', mass: M, radius: R, posX: 5 * s, posY: 0, posZ: (offset / 2) * s,
      velX: -speed * s, velY: 0, velZ: 0.1, colorTemp: 7000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0,
      diskInnerMul: 2, diskOuterMul: 4, spin: 0,
    });
  }
  e.initializeState();
  for (let i = 0; i < seconds * 60; i++) e.step(1 / 60);
  const stars = e.bodies.filter((b) => b.active);
  const p = e.particles;
  let lz = stars.reduce((sum, b) => sum + b.mass * (b.posX * b.velY - b.posY * b.velX) + (b.angularMomentum?.[2] ?? 0), 0);
  let ly = stars.reduce((sum, b) => sum + b.mass * (b.posZ * b.velX - b.posX * b.velZ) + (b.angularMomentum?.[1] ?? 0), 0);
  let gas = 0, pz = stars.reduce((sum, b) => sum + b.mass * b.velZ, 0), mass = stars.reduce((sum, b) => sum + b.mass, 0);
  for (let i = 0; i < p.count; i++) {
    if (!(p.flags[i] & PARTICLE_FLAG_ALIVE)) continue;
    gas += p.mass[i];
    pz += p.mass[i] * p.velZ[i];
    lz += p.mass[i] * (p.posX[i] * p.velY[i] - p.posY[i] * p.velX[i]);
    ly += p.mass[i] * (p.posZ[i] * p.velX[i] - p.posX[i] * p.velZ[i]);
  }
  mass += gas;
  return { stars, gas, mass, pz, ly, lz };
}

describe('Star collision', () => {
  it('merges a slow head-on pair and sheds the published share', () => {
    const { stars, gas, mass } = pair(0.05, 0);
    expect(stars).toHaveLength(1);
    // Equal stars: q/(1+q)^2 = 1/4. Periastron is zero head-on.
    const loss = 0.157 * 0.25 * (0.4652 / 0.2833);
    expect(gas / (2 * M)).toBeGreaterThan(0.8 * loss);
    expect(gas / (2 * M)).toBeLessThan(1.1 * loss);
    expect(mass).toBeCloseTo(2 * M, 3);
  });

  it('keeps the momentum of the pair in the remnant and the shed gas', () => {
    const { pz } = pair(0.05, 0);
    expect(pz).toBeCloseTo(2 * M * 0.1, 2);
  });

  it('captures a grazing pass inside the capture radius and lets one outside it go', () => {
    expect(pair(0.6, 1).stars).toHaveLength(1);
    const outside = pair(0.6, 3);
    expect(outside.stars).toHaveLength(2);
    expect(outside.gas).toBe(0);
  });

  it('books the orbital angular momentum in the spin of the remnant and the shed gas', () => {
    // Gas is test matter after the merger, so compare just after contact.
    const { stars, ly } = pair(0.6, 1, 10);
    expect(stars).toHaveLength(1);
    // Before: the pair at x = +-5, z = +-0.5, velocity -+0.6 along x; the common drift along z has no y part.
    expect(ly).toBeCloseTo(-2 * M * 0.5 * 0.6, 1);
  });

  // The user's action: a click adds a star, a second click adds another one over it.
  it.each([0, 25])('merges a star clicked onto a star (hole mass %f) and throws off gas', (holeMass) => {
    const e = new PhysicsEngine();
    e.reset();
    if (holeMass) hole(e, holeMass, 0, 0).radius = 2;
    for (const [x, z] of [[22, 0], [22, 2.5]]) {
      const [velX, velY, velZ] = e.launchVelocity(x, 0, z, 0, 0, 0, 0, M);
      e.addBody({
        name: 'star', kind: 'star', mass: M, radius: R, posX: x, posY: 0, posZ: z, velX, velY, velZ,
        colorTemp: 7000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 2, diskOuterMul: 4, spin: 0,
      });
    }
    e.initializeState();
    for (let i = 0; i < 20 * 60; i++) e.step(1 / 60);
    expect(e.bodies.filter((b) => b.active && b.kind === 'star')).toHaveLength(1);
    const p = e.particles;
    let tails = 0;
    for (let i = 0; i < p.count; i++) if (p.flags[i] & PARTICLE_FLAG_TIDAL && p.flags[i] & PARTICLE_FLAG_ALIVE) tails++;
    expect(tails).toBeGreaterThan(100);
  });

  // Unequal stars, a small pool and stars on one spot: the balance holds to rounding at contact.
  it.each([
    ['unequal', 5, 0.5, 2, 20_000], ['a pool with 100 slots', 1.5, 1.5, 2, 100],
    ['a full pool', 1.5, 1.5, 2, 0], ['deep overlap', 1.5, 1.5, 0.3, 20_000], ['one spot', 1.5, 1.5, 0, 20_000],
  ])('balances mass, mass centre, momentum and angular momentum: %s', (_, m1, m2, gap, free) => {
    const e = new PhysicsEngine();
    e.reset();
    const p = e.particles;
    for (let i = p.capacity - free; i > 0; i--) p.setParticle(p.acquireSlot(p.capacity), 500, 0, 0, 0, 0, 0, 1, 0, PARTICLE_FLAG_ALIVE);
    const stars = ([[m1, -gap / 2, 0.1], [m2, gap / 2, -0.1]] as const).map(([mass, x, vz]) => e.addBody({
      name: 'star', kind: 'star', mass, radius: Math.cbrt(mass) * 1.6, posX: x + 1, posY: 2, posZ: 0, velX: 0.2, velY: 0, velZ: vz,
      colorTemp: 7000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 2, diskOuterMul: 4, spin: 0,
    })!);
    const total = () => {
      const t = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      const add = (m: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, s = [0, 0, 0]) =>
        [m, m * x, m * y, m * z, m * vx, m * vy, m * vz,
          m * (y * vz - z * vy) + s[0], m * (z * vx - x * vz) + s[1], m * (x * vy - y * vx) + s[2]]
          .forEach((value, i) => { t[i] += value; });
      for (const b of stars) if (b.active) add(b.mass, b.posX, b.posY, b.posZ, b.velX, b.velY, b.velZ, b.angularMomentum);
      for (let i = 0; i < p.count; i++) {
        if (p.flags[i] & PARTICLE_FLAG_TIDAL) add(p.mass[i], p.posX[i], p.posY[i], p.posZ[i], p.velX[i], p.velY[i], p.velZ[i]);
      }
      return t;
    };
    const before = total();
    // The merger alone, with no motion or forces in between.
    (e as unknown as { radiateAndMerge(dt: number): void }).radiateAndMerge(1 / 60);
    expect(stars.filter((s) => s.active)).toHaveLength(1);
    // The render draws this sparse shell thinner than a stream.
    for (let i = 0; i < p.count; i++) if (p.flags[i] & PARTICLE_FLAG_TIDAL) expect(p.donor[i]).toBe(MERGER_EJECTA);
    // Parcels are stored in single precision.
    total().forEach((value, i) => expect(value).toBeCloseTo(before[i], 4));
  });

  it('winds the tails: the shed gas carries angular momentum and stays out of the remnant', () => {
    const { stars, ly, gas } = pair(0.6, 1, 20);
    const own = stars[0].angularMomentum![1] + stars[0].mass * (stars[0].posZ * stars[0].velX - stars[0].posX * stars[0].velZ);
    expect(gas / (2 * M)).toBeGreaterThan(0.03);
    expect((ly - own) / ly).toBeGreaterThan(0.01);
  });

  it('lets a fast pair go through', () => {
    // The criterion holds for the orbit at first contact, also where the stars then overlap deeply.
    // Speed 1.5, offset 0.6: r_cap 0.28, periastron 0.36.
    for (const [speed, offset] of [[3, 2], [1.5, 0.6]]) {
      const { stars, gas } = pair(speed, offset);
      expect(stars).toHaveLength(2);
      expect(gas).toBe(0);
    }
  });
});

describe('the merger law without an engine step', () => {
  const star = (posX: number): MassiveBody => ({
    id: posX, active: true, name: 'star', kind: 'star' as const, mass: M, radius: R, posX, posY: 0, posZ: 0,
    velX: 0, velY: 0, velZ: 0, colorTemp: 7000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0,
    diskInnerMul: 2, diskOuterMul: 4, spin: 0, accX: 0, accY: 0, accZ: 0, flareEnergy: 0, absorbedCount: 0,
  });

  it('leaves stars that do not touch, and keeps the mass of stars that do', () => {
    const e = new PhysicsEngine();
    const apart = [star(-2 * R), star(2 * R)];
    expect(collideStars(apart[0], apart[1], e.particles, e.config, [])).toBe(false);
    const a = star(-0.9 * R), b = star(0.9 * R);
    const tidal: number[] = [];
    expect(collideStars(a, b, e.particles, e.config, tidal)).toBe(true);
    const shed = tidal.reduce((sum, i) => sum + e.particles.mass[i], 0);
    expect(shed).toBeGreaterThan(0);
    expect(a.mass + shed).toBeCloseTo(2 * M, 5);
    expect(b.active).toBe(false);
  });
});
