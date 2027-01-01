/**
 * @law A star of mass m and radius R is torn apart by a hole of mass M inside
 *      the tidal radius r_t = R (M/m)^(1/3) (Rees 1988); an n = 3/2 star is fully
 *      destroyed for beta = r_t / r_p >= 0.9 (Guillochon & Ramirez-Ruiz 2013).
 *      On a bound orbit with e > 1 - (2 / beta) (m/M)^(1/3) part of the debris
 *      escapes and the rest falls back (Hayasaki, Stone & Loeb 2013). A click
 *      alone gives a circular orbit: only the orbit that the user throws, or a
 *      circle inside r_t, brings the star to be torn.
 * Source: https://doi.org/10.1088/0004-637X/767/1/25
 * Source: https://doi.org/10.1093/mnras/stt871
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL } from './particlePool.ts';

const M = 25, MASS = 1.5, RADIUS = Math.cbrt(MASS) * 1.6, RS = 2;
const RT = RADIUS * Math.cbrt(M / MASS);
const TIDAL = PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL;

/** Places the button's star at distance `r` with the velocity of a click, or of a drag by (dx, dz). */
function place(r: number, dx = 0, dz = 0) {
  const engine = new PhysicsEngine();
  engine.reset(5);
  const bh = hole(engine, M, 0, 0);
  bh.radius = RS;
  const [velX, velY, velZ] = engine.launchVelocity(r, 0, 0, dx, 0, dz, 0, MASS);
  const star = engine.addBody({ ...bh, name: 'star', kind: 'star', mass: MASS, radius: RADIUS,
    posX: r, posY: 0, posZ: 0, velX, velY, velZ, colorTemp: 7000 })!;
  engine.initializeState();
  const distance = () => Math.hypot(star.posX - bh.posX, star.posY - bh.posY, star.posZ - bh.posZ);
  return { engine, bh, star, distance };
}

/** Runs until the star is gone, at most `seconds`. */
function run({ engine, star }: ReturnType<typeof place>, seconds: number) {
  for (let i = 0; i < seconds / engine.config.fixedDt && star.active; i++) engine.step(engine.config.fixedDt);
}

describe('a star that the user adds near a hole', () => {
  it.each([12, 16, 22])('stays in orbit after a click at r = %f, outside the Roche limit', (r) => {
    const { engine, distance } = place(r);
    const period = 2 * Math.PI * Math.sqrt(r * (r - RS) ** 2 / (engine.config.G * M));
    let min = r;
    for (let i = 0; i < period / engine.config.fixedDt; i++) {
      engine.step(engine.config.fixedDt);
      min = Math.min(min, distance());
    }
    expect(min / r).toBeGreaterThan(0.98);
  }, 60_000);

  it('is torn apart by a click inside the tidal radius', () => {
    const placed = place(0.95 * RT);
    run(placed, 10);
    expect(placed.star.active).toBe(false);
  });

  // A drag of 0.3 r across the radius starts at 0.6 of the circular speed: the
  // pericentre of that orbit lies inside the tidal radius.
  it('thrown inward by a drag is torn into debris that partly escapes and mostly falls back', () => {
    const placed = place(16, 0, 0.3 * 16);
    run(placed, 60);
    const { engine, bh, star } = placed;
    expect(star.active).toBe(false);
    const p = engine.particles;
    let bound = 0, free = 0;
    for (let i = 0; i < p.count; i++) {
      if ((p.flags[i] & TIDAL) !== TIDAL) continue;
      const r = Math.hypot(p.posX[i] - bh.posX, p.posY[i] - bh.posY, p.posZ[i] - bh.posZ);
      const v2 = (p.velX[i] - bh.velX) ** 2 + (p.velY[i] - bh.velY) ** 2 + (p.velZ[i] - bh.velZ) ** 2;
      if (v2 / 2 - engine.config.G * M / (r - RS) < 0) bound += p.mass[i];
      else free += p.mass[i];
    }
    expect(free).toBeGreaterThan(0.02 * MASS);
    expect(bound).toBeGreaterThan(free);
  }, 60_000);

  // Gas that leaves a photosphere starts at its temperature: nothing has heated it yet.
  it('releases gas no hotter than its surface', () => {
    const { engine, star } = place(RT / 0.95);
    engine.step(engine.config.fixedDt);
    const p = engine.particles;
    let hottest = 0;
    for (let i = 0; i < p.count; i++) if ((p.flags[i] & TIDAL) === TIDAL) hottest = Math.max(hottest, p.temp[i]);
    expect(hottest).toBeGreaterThan(0);
    expect(hottest).toBeLessThanOrEqual(star.colorTemp);
  });
});
