/**
 * @law Tidal disruption of a star on a parabola: it is destroyed within an order-unity factor
 *      of r_t = R (M/m)^(1/3), and about half of the debris escapes. The debris energy spread
 *      is compared with the frozen-in estimate ±G M R / r_t²; the engine does not match it.
 * Source: https://doi.org/10.1038/333523a0 (Rees 1988: r_t, half bound and half unbound)
 * Source: https://doi.org/10.1093/mnras/stt1270 (Stone, Sari & Loeb 2013: energy spread frozen at r_t)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';

function disrupt(mStar: number, mHole: number) {
  const radius = 1;
  const engine = new PhysicsEngine({ usePaczynskiWiita: false, c: 1000 });
  engine.reset(5);
  const bh = hole(engine, mHole, 0, 0);
  const rt = radius * Math.cbrt(mHole / mStar), start = 6 * rt;
  // Parabola with its closest point at r_t.
  const f = -Math.acos((2 * rt) / start - 1), k = Math.sqrt((mHole + mStar) / (2 * rt));
  const star = engine.addBody({
    ...bh, name: 'star', kind: 'star', mass: mStar, radius,
    posX: start * Math.cos(f), posZ: start * Math.sin(f), velX: -k * Math.sin(f), velZ: k * (1 + Math.cos(f)),
  })!;
  engine.initializeState();
  let at = 0;
  for (let step = 0; step < 120 * 400 && star.active; step++) {
    at = Math.hypot(star.posX - bh.posX, star.posZ - bh.posZ) / rt;
    engine.step(engine.config.fixedDt);
  }
  const p = engine.particles;
  let mass = 0, unbound = 0, low = Infinity, high = -Infinity;
  for (let i = 0; i < p.count; i++) {
    if (!(p.flags[i] & 1)) continue;
    const energy = 0.5 * ((p.velX[i] - bh.velX) ** 2 + (p.velY[i] - bh.velY) ** 2 + (p.velZ[i] - bh.velZ) ** 2)
      - bh.mass / Math.hypot(p.posX[i] - bh.posX, p.posY[i] - bh.posY, p.posZ[i] - bh.posZ);
    mass += p.mass[i];
    if (energy > 0) unbound += p.mass[i];
    low = Math.min(low, energy);
    high = Math.max(high, energy);
  }
  return { destroyed: !star.active, at, unbound: unbound / mass, spread: (high - low) / 2 / ((mHole * radius) / rt ** 2) };
}

describe('tidal disruption', () => {
  it.each([[1, 64], [0.5, 512]])('star of mass %d at a hole of mass %d', (mStar, mHole) => {
    const { destroyed, at, unbound, spread } = disrupt(mStar, mHole);
    console.log({ destroyed, distanceInRt: at, unbound, spreadInReferenceUnits: spread });
    expect(destroyed).toBe(true);
    // The law fixes r_t only to order unity. The 1.26 r_t here is the engine's own threshold
    // (2GM/d³ = Gm/R³), recorded so that a change shows. 1% covers one time step.
    expect(Math.abs(at / Math.cbrt(2) - 1)).toBeLessThan(0.01);
    expect(Math.abs(unbound - 0.5)).toBeLessThan(0.02);
    // Known simplification, not the law: the debris leaves 2.2 to 2.6 times faster apart
    // than the frozen-in estimate (the star is stretched and then also kicked).
    expect(spread).toBeGreaterThan(2.2);
    expect(spread).toBeLessThan(2.6);
  }, 60_000);
});
