/**
 * @law Tidal disruption of a star on a parabola: it is destroyed at r_t = R (M/m)^(1/3),
 *      about half of the debris escapes, and the debris energy spread is the one frozen in
 *      at r_t: ±G M R / r_t².
 *      "Half" holds for R ≪ r_t. For a uniform sphere with one velocity the escaping part is
 *      exactly the volume farther from the hole than the centre: 1/2 + 3R/(16 r_t).
 *      Mass is conserved: what the star loses is debris, what falls back is hole mass.
 * Source: https://doi.org/10.1038/333523a0 (Rees 1988: r_t, half bound and half unbound)
 * Source: https://doi.org/10.1093/mnras/stt1270 (Stone, Sari & Loeb 2013: energy spread frozen at r_t)
 * Source: https://doi.org/10.1007/s11214-021-00818-7 (Rossi et al. 2021: review of both)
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
  // Orbit reaching a little inside r_t (penetration factor 1.1), with zero energy
  // in the field of the hole alone at r_t: the parabola of the law, also when the
  // star's own mass is not small and the two bodies both move.
  const rp = rt / 1.1;
  const energy = -mStar / rt, mu = mHole + mStar;
  const speed2 = 2 * (energy + mu / start);
  const momentum = rp * Math.sqrt(2 * (energy + mu / rp));
  const vt = momentum / start, vr = -Math.sqrt(speed2 - vt ** 2);
  const star = engine.addBody({ ...bh, name: 'star', kind: 'star', mass: mStar, radius, posX: start, velX: vr, velZ: vt })!;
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
    const binding = 0.5 * ((p.velX[i] - bh.velX) ** 2 + (p.velY[i] - bh.velY) ** 2 + (p.velZ[i] - bh.velZ) ** 2)
      - bh.mass / Math.hypot(p.posX[i] - bh.posX, p.posY[i] - bh.posY, p.posZ[i] - bh.posZ);
    mass += p.mass[i];
    if (binding > 0) unbound += p.mass[i];
    low = Math.min(low, binding);
    high = Math.max(high, binding);
  }
  return { engine, bh, star, destroyed: !star.active, at, unbound: unbound / mass, spread: (high - low) / 2 / ((mHole * radius) / rt ** 2) };
}

describe('tidal disruption', () => {
  it.each([[1, 64], [0.5, 512]])('star of mass %d at a hole of mass %d', (mStar, mHole) => {
    const { destroyed, at, unbound, spread } = disrupt(mStar, mHole);
    console.log({ destroyed, distanceInRt: at, unbound, spreadInReferenceUnits: spread });
    expect(destroyed).toBe(true);
    // 1% covers one time step.
    expect(Math.abs(at - 1)).toBeLessThan(0.01);
    // R / r_t = (m / M)^(1/3) here.
    expect(Math.abs(unbound - 0.5 - (3 / 16) * Math.cbrt(mStar / mHole))).toBeLessThan(0.02);
    // A sphere of radius R at distance r_t: the exact potential difference across
    // it is G M R / (r_t² - R²), 7% above the linear estimate at R = r_t / 4.
    expect(Math.abs(spread - 1)).toBeLessThan(0.1);
  }, 60_000);

  it('debris that falls back moves its mass to the hole and frees its slots', () => {
    const { engine, bh } = disrupt(1, 64);
    const p = engine.particles;
    // A wide horizon, so that no parcel can cross it in one step.
    engine.config.c = 20;
    const before = bh.mass;
    let gas = 0;
    for (let i = 0; i < p.count; i++) {
      if (!(p.flags[i] & 1)) continue;
      gas += p.mass[i];
      Object.assign(p.posX, { [i]: bh.posX });
      Object.assign(p.posY, { [i]: bh.posY });
      Object.assign(p.posZ, { [i]: bh.posZ });
      Object.assign(p.velX, { [i]: bh.velX });
      Object.assign(p.velY, { [i]: bh.velY });
      Object.assign(p.velZ, { [i]: bh.velZ });
    }
    expect(gas).toBeGreaterThan(0);
    engine.step(engine.config.fixedDt);
    expect(Math.abs(bh.mass - before - gas) / gas).toBeLessThan(1e-6);
    expect(p.aliveCount).toBe(0);
    // No dead slot stays in the range that physics and drawing walk.
    expect(p.count).toBe(0);
  }, 60_000);
});
