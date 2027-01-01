/**
 * @law Torn gas is never moved into a hole by a clock. To keep the number of parcels bounded,
 *      two old parcels that are close in place and in velocity become one parcel of their
 *      summed mass, at their centre of mass, with their total momentum. The kinetic energy
 *      of the relative motion becomes heat, as in a collision of sticky particles.
 * Source: https://doi.org/10.1016/j.cma.2012.12.014 (Vacondio et al. 2013: pairwise coalescing
 *      of fluid particles conserves mass and momentum)
 * Source: https://doi.org/10.1146/annurev.aa.19.090181.001033 (Pringle 1981: a process that damps
 *      relative gas motion turns its energy into heat)
 */
import { describe, expect, it } from 'vitest';
import { mergeDebris } from './collisions.ts';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';
import { ParticlePool, PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL } from './particlePool.ts';

const TIDAL = PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL;

/** A stream of `n` parcels 30..60 from the origin, moving around it, with small random spread. */
function stream(n: number) {
  const p = new ParticlePool(n);
  let seed = 7;
  const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  for (let i = 0; i < n; i++) {
    const a = rng() * 0.4, r = 45 + rng() * 2, v = Math.sqrt(100 / r);
    p.setParticle(i, r * Math.cos(a) + rng() * 0.2, rng() * 0.5, r * Math.sin(a) + rng() * 0.2,
      -v * Math.sin(a) + rng() * 0.04, rng() * 0.04, v * Math.cos(a) + rng() * 0.04, 4000, 1e-3 * (1 + rng()), TIDAL);
    p.age[i] = 30;
  }
  return p;
}

function totals(p: ParticlePool) {
  let mass = 0, px = 0, py = 0, pz = 0, lx = 0, ly = 0, lz = 0, kinetic = 0, heat = 0;
  for (let i = 0; i < p.count; i++) {
    if (!(p.flags[i] & PARTICLE_FLAG_ALIVE)) continue;
    const m = p.mass[i], x = p.posX[i], y = p.posY[i], z = p.posZ[i];
    const u = p.velX[i], v = p.velY[i], w = p.velZ[i];
    mass += m; px += m * u; py += m * v; pz += m * w;
    lx += m * (y * w - z * v); ly += m * (z * u - x * w); lz += m * (x * v - y * u);
    kinetic += 0.5 * m * (u * u + v * v + w * w);
    heat += m * p.temp[i];
  }
  return { mass, px, py, pz, lx, ly, lz, kinetic, heat };
}

describe('merging of old torn gas', () => {
  it('keeps mass and momentum, keeps angular momentum within 1e-4 and turns lost motion into heat', () => {
    const p = stream(4000);
    const before = totals(p);
    mergeDebris(p, 22, 2000);
    const after = totals(p);
    expect(p.aliveCount).toBeLessThan(3000);
    expect(p.aliveCount).toBeGreaterThanOrEqual(2000);
    expect(Math.abs(after.mass / before.mass - 1)).toBeLessThan(1e-6);
    const p0 = Math.hypot(before.px, before.py, before.pz);
    expect(Math.hypot(after.px - before.px, after.py - before.py, after.pz - before.pz) / p0).toBeLessThan(1e-5);
    const l0 = Math.hypot(before.lx, before.ly, before.lz);
    expect(Math.hypot(after.lx - before.lx, after.ly - before.ly, after.lz - before.lz) / l0).toBeLessThan(1e-4);
    expect(after.kinetic).toBeLessThan(before.kinetic);
    expect(after.heat).toBeGreaterThan(before.heat);
  });

  it('merges only old torn gas of one star that is close in place and velocity', () => {
    const pairs: [number, (p: ParticlePool) => void][] = [
      [1, () => {}],
      [2, (p) => { p.posX[1] += 1; }], // too far apart
      [2, (p) => { p.velZ[1] *= 1.2; }], // too different in velocity
      [2, (p) => { p.age[1] = 10; }], // young
      [2, (p) => { p.flags[1] = PARTICLE_FLAG_ALIVE; }], // disk gas
      [2, (p) => { p.donor[1] = 5; }], // another star
    ];
    for (const [alive, change] of pairs) {
      const p = new ParticlePool(2);
      for (let i = 0; i < 2; i++) {
        p.setParticle(i, 40.05, 0.05, 0.05 + 0.01 * i, 0, 0, 1.5, 4000, 1e-3, TIDAL);
        p.age[i] = 30;
      }
      change(p);
      mergeDebris(p, 22, 0);
      expect(p.aliveCount).toBe(alive);
    }
  });

  it('is what the engine does with old debris: it stays in orbit, bounded in number', () => {
    const engine = new PhysicsEngine();
    engine.reset(1);
    const bh = hole(engine, 10, 0, 0);
    const from = stream(6000), p = engine.particles;
    for (let i = 0; i < from.count; i++) {
      p.setParticle(i, from.posX[i], from.posY[i], from.posZ[i], from.velX[i], from.velY[i], from.velZ[i], 4000, from.mass[i], TIDAL);
    }
    engine.initializeState();
    // The parcels grow old only after the scene is set up: merging must happen while time runs.
    p.age.fill(30, 0, from.count);
    const before = totals(p).mass, mass = bh.mass;
    for (let i = 0; i < 120 * 10; i++) engine.step(engine.config.fixedDt);
    expect(bh.mass).toBe(mass);
    expect(Math.abs(totals(p).mass / before - 1)).toBeLessThan(1e-6);
    expect(p.aliveCount).toBeLessThan(3500);
  }, 120_000);

  it('does not let old torn gas stand in for the disk gas that the donor supplies', () => {
    const engine = new PhysicsEngine();
    engine.reset(1);
    hole(engine, 10, 0, 0);
    const p = engine.particles;
    for (let i = 0; i < 400; i++) p.setParticle(i, 40 + 0.01 * i, 0, 0, 0, 0, 0.5, 4000, 1e-3, TIDAL);
    p.setParticle(400, 20, 0, 0, 0, 0, 0.7, 4000, 1e-3);
    engine.config.enableAccretionFeed = true;
    engine.targetParticleCount = 300;
    engine.initializeState();
    for (let i = 0; i < 120 * 2; i++) engine.step(engine.config.fixedDt);
    let disk = 0;
    for (let i = 0; i < p.count; i++) if (p.flags[i] === PARTICLE_FLAG_ALIVE) disk++;
    expect(disk).toBeGreaterThan(1);
  });
});
