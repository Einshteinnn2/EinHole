/**
 * @law One law for every body, by mass and density:
 *      1. The pull grows towards a hole: a = GM / (r − rs)² (Paczynski & Wiita 1980).
 *      2. Tides: a body's stretch and its Roche limit d = 2.455 R (M/m)^(1/3) depend on its mean
 *         density only. The engine uses Roche's 2.44, 0.6% inside that value. Equal densities: the same limit and shape. A thinner body is torn first.
 *      3. Gravity assist: a light body that passes a moving mass keeps its speed relative to that
 *         mass and changes only direction, so in the outside frame it is thrown out faster (Broucke 1988).
 *      Tolerance: 5e-5 for the pull; 1% for the Roche coefficient; 5e-10 for equal densities;
 *      0.5% for the relative speed (leapfrog step of the engine).
 * Source: https://arxiv.org/abs/0904.0913 (Abramowicz 2009)
 * Source: https://doi.org/10.1086/147716 (Chandrasekhar 1963)
 * Source: https://doi.org/10.2514/6.1988-4220 (Broucke 1988)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';

describe('the pull grows towards the hole', () => {
  it('follows GM / (r − rs)² at every distance', () => {
    const pulls = [44, 22, 11, 6].map((r) => {
      const engine = new PhysicsEngine({ softening: 0 }); // G = 1, c = 5: rs = 2 for mass 25
      engine.reset(1);
      const bh = hole(engine, 25, 0, 0);
      const probe = engine.addBody({ ...bh, name: 'probe', kind: 'planet', mass: 1e-9, radius: 0.1, posX: r })!;
      engine.initializeState();
      expect(-probe.accX / (25 / (r - 2) ** 2)).toBeCloseTo(1, 4);
      return -probe.accX;
    });
    expect(pulls).toEqual([...pulls].sort((a, b) => a - b));
  });
});

/** A star at rest `distance` from a hole of mass 64, after one step. */
function star(mass: number, radius: number, distance: number) {
  const engine = new PhysicsEngine({ usePaczynskiWiita: false, c: 1000 });
  engine.reset(3);
  const bh = hole(engine, 64, 0, 0);
  const body = engine.addBody({ ...bh, name: 'star', kind: 'star', mass, radius, posX: distance })!;
  engine.initializeState();
  const { stretch, roche } = engine.tidalField(body)!;
  engine.step(engine.config.fixedDt);
  return { stretch, roche, lost: mass - body.mass };
}

describe('tides act by density', () => {
  const distance = 1.3 * 2.44 * 4; // 30% outside the limit of a star with mass 1, radius 1

  it('gives two stars of equal density the same limit and shape', () => {
    const small = star(1, 1, distance), big = star(8, 2, distance);
    expect(Math.abs(small.roche / (2.455 * Math.cbrt(64)) - 1)).toBeLessThan(0.01);
    expect(big.roche).toBeCloseTo(small.roche, 9);
    expect(big.stretch).toBeCloseTo(small.stretch, 9);
    expect([small.lost, big.lost]).toEqual([0, 0]);
  });

  it('tears the thinner star where the denser one stays whole', () => {
    const dense = star(1, 1, distance), thin = star(1, 2, distance);
    expect(thin.stretch).toBeGreaterThan(dense.stretch);
    expect(dense.lost).toBe(0);
    expect(thin.lost).toBeGreaterThan(0);
  });
});

describe('gravity assist', () => {
  it('throws a resting body out by the pass of a moving hole', () => {
    const engine = new PhysicsEngine({ usePaczynskiWiita: false, c: 1000, softening: 0 });
    engine.reset(1);
    const speed = 1, start = 300, side = 25; // G M / (side · speed²) = 1: the path turns by 90°
    const bh = hole(engine, 25, 0, speed);
    bh.posZ = -start;
    // Dense enough to stay whole at the pass: its own Roche limit is about 7.
    const probe = engine.addBody({ ...bh, name: 'probe', kind: 'planet', mass: 1e-3, radius: 0.1,
      posX: side, posZ: 0, velZ: 0 })!;
    engine.initializeState();
    const gap = () => Math.hypot(probe.posX - bh.posX, probe.posY - bh.posY, probe.posZ - bh.posZ);
    const relative = () => Math.hypot(probe.velX - bh.velX, probe.velY - bh.velY, probe.velZ - bh.velZ);
    const far = gap(), before = relative();
    let closest = far;
    for (let i = 0; i < 2000 / engine.config.fixedDt && !(gap() >= far && closest < far / 2); i++) {
      engine.step(engine.config.fixedDt);
      closest = Math.min(closest, gap());
    }
    expect(probe.active).toBe(true);
    expect(closest).toBeLessThan(far / 2);
    expect(relative() / before).toBeCloseTo(1, 2);
    expect(Math.hypot(probe.velX, probe.velY, probe.velZ)).toBeGreaterThan(1.2 * speed);
  }, 600_000);
});
