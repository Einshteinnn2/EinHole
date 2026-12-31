/**
 * @law Fluid Roche limit: a self-gravitating fluid body loses matter inside
 *      d = 2.455 R (M/m)^(1/3) and keeps it outside.
 *      The engine uses 2.44 (Roche's classical approximate value), 0.6% inside Chandrasekhar's value, which is for a
 *      star in a synchronous circular orbit. This test holds a star at rest and brackets ±2%.
 * Source: https://doi.org/10.1086/147716 (Chandrasekhar 1963, Roche ellipsoids)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';

/** Mass a star at rest at `factor` Roche distances loses in the first step. */
function lost(factor: number) {
  const mStar = 1, mHole = 64, radius = 1;
  const engine = new PhysicsEngine({ usePaczynskiWiita: false, c: 1000 });
  engine.reset(3);
  const bh = hole(engine, mHole, 0, 0);
  const star = engine.addBody({
    ...bh, name: 'star', kind: 'star', mass: mStar, radius, posX: factor * 2.455 * radius * Math.cbrt(mHole / mStar),
  })!;
  engine.initializeState();
  engine.step(engine.config.fixedDt);
  return mStar - star.mass;
}

describe('Roche limit', () => {
  it('strips a star 2% inside and leaves it whole 2% outside', () => {
    expect(lost(0.98)).toBeGreaterThan(0);
    expect(lost(1.02)).toBe(0);
  });
});
