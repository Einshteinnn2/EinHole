/**
 * @law A star of mass m and radius R is torn apart by a hole of mass M at the
 *      tidal radius r_t = R (M/m)^(1/3) (Rees 1988); an n = 3/2 star is fully
 *      destroyed for beta = r_t / r_p >= 0.9 (Guillochon & Ramirez-Ruiz 2013).
 *      On a bound orbit with e > 1 - (2 / beta) (m/M)^(1/3) part of the debris
 *      escapes and the rest falls back (Hayasaki, Stone & Loeb 2013). A tapped
 *      star near the hole starts at the far point of such an ellipse, with
 *      r_p = 0.93 r_t (beta = 1.08).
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

/** Places the button's star at distance `r` with the velocity of a tap or a drag. */
function place(r: number, drag = 0) {
  const engine = new PhysicsEngine();
  engine.reset(5);
  const bh = hole(engine, M, 0, 0);
  bh.radius = RS;
  const [velX, velY, velZ] = engine.launchVelocity(r, 0, 0, drag, 0, 0, 0, { mass: MASS, radius: RADIUS });
  const star = engine.addBody({ ...bh, name: 'star', kind: 'star', mass: MASS, radius: RADIUS,
    posX: r, posY: 0, posZ: 0, velX, velY, velZ, colorTemp: 7000 })!;
  engine.initializeState();
  const distance = () => Math.hypot(star.posX - bh.posX, star.posY - bh.posY, star.posZ - bh.posZ);
  return { engine, bh, star, distance, speed: Math.hypot(velX, velY, velZ) };
}

describe('a star tapped near a hole', () => {
  // Reference speeds: ellipse from r to pericentre r_t in the Paczynski-Wiita pull,
  // held at its 3 r_s value inside that radius as the engine holds it, G = 1,
  // integrated with SciPy (solve_ivp, rtol 1e-10), independent of the engine: the
  // closest approach is 0.93 r_t = 4.3509.
  it.each([[16, 1.0918], [22, 0.8086]])('starts at r = %f on the ellipse of the reference', (r, reference) => {
    expect(Math.abs(place(r).speed / reference - 1)).toBeLessThan(0.01);
  });

  it('is torn apart into debris that partly escapes and mostly falls back', () => {
    const { engine, bh, star } = place(16);
    for (let i = 0; i < 60 / engine.config.fixedDt && star.active; i++) engine.step(engine.config.fixedDt);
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

  it('circles after a tap far from the hole', () => {
    const { engine, distance } = place(30);
    const period = 2 * Math.PI * Math.sqrt(30 * 28 ** 2 / (engine.config.G * M));
    let min = 30;
    for (let i = 0; i < period / engine.config.fixedDt; i++) {
      engine.step(engine.config.fixedDt);
      min = Math.min(min, distance());
    }
    expect(min / 30).toBeGreaterThan(0.8);
  }, 60_000);

  it('keeps the speed that the user drags', () => {
    expect(place(16, 4).speed).toBeCloseTo(Math.sqrt(M * 16) / 14 * 0.5, 5);
  });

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
