/**
 * @law Equilibrium tide: a fluid star outside its Roche limit is already elongated
 *      toward the hole, and far out the elongation scales as (M/m)(R/d)^3.
 *      This test checks the scaling, not the size of the bulge (the fluid Love number).
 * Source: https://doi.org/10.1017/CBO9781139174817 (Murray & Dermott, Solar System Dynamics, ch. 4)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';

/** Elongation minus one of a star at rest at `d` units of R (M/m)^(1/3). */
function bulge(d: number) {
  const mStar = 1, mHole = 64, radius = 1;
  const engine = new PhysicsEngine({ usePaczynskiWiita: false, c: 1000 });
  engine.reset(3);
  const bh = hole(engine, mHole, 0, 0);
  const star = engine.addBody({
    ...bh, name: 'star', kind: 'star', mass: mStar, radius, posX: d * radius * Math.cbrt(mHole / mStar),
  })!;
  return engine.tidalField(star)!.stretch - 1;
}

describe('equilibrium tide', () => {
  it('stretches a star before breakup, as the cube of the inverse distance', () => {
    expect(bulge(6)).toBeGreaterThan(0);
    expect(Math.abs(bulge(4) / bulge(6) / (6 / 4) ** 3 - 1)).toBeLessThan(0.05);
  });
});
