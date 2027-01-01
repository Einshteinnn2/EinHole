/**
 * @law Torn gas that spreads gets optically thin: tau = kappa * Sigma, and the column of a
 *      parcel's gas is Sigma = rho h with h ~ (m / rho)^(1/3), so Sigma ~ rho^(2/3). The gas
 *      leaves its star in a ball at one density; a ball that grows k times in size has 1/k^2
 *      of the column. The grid reads a fresh ball below its true density (it smooths over one
 *      cell), so the start is the grid's own first reading of that tear.
 * Source: https://doi.org/10.1002/9783527618170 (Rybicki & Lightman 1979, sec. 1.4)
 * Source: https://arxiv.org/abs/0709.0832 (Price 2007, smoothing length h ~ (m / rho)^(1/nu))
 */
import { describe, expect, it } from 'vitest';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL, ParticlePool } from '../physics/particlePool.ts';
import { PhysicsEngine } from '../physics/engine.ts';
import { TornColumn } from './debrisColumn.ts';

const FRESH = 0.02;
const donors = new Map([[3, FRESH]]);

/** The density grid holds mass per cell of edge 0.9. */
const PER_CELL = 0.9 ** 3;
function torn(rho: number) {
  const p = new ParticlePool(1);
  p.flags[0] = PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL;
  p.mass[0] = 2e-4;
  p.donor[0] = 3;
  p.density[0] = rho < 0 ? rho : rho * PER_CELL;
  p.age[0] = 30;
  return p;
}
const drawn = (p: ParticlePool, column = new TornColumn(p.capacity)) => column.mass(p, 0, donors) / p.mass[0]!;

describe('column of torn gas', () => {
  it.each([2, 3, 6])('falls as 1/k^2 when the gas has grown %i times', (k) => {
    expect(drawn(torn(FRESH / k ** 3))).toBeCloseTo(1 / k ** 2, 4);
  });

  /** The user's tap: a star inside its tidal radius, torn by the engine itself. */
  function tear(radius: number, x = 2 * radius, speed = 1.2, kind: 'star' | 'planet' = 'star') {
    const engine = new PhysicsEngine();
    const body = { velX: 0, velY: 0, velZ: 0, posY: 0, posZ: 0, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, spin: 0 };
    engine.addBody({ ...body, name: 'hole', kind: 'black_hole', mass: 10, radius: 0, posX: 0, colorTemp: 6000, diskInnerMul: 3, diskOuterMul: 12 });
    const star = engine.addBody({ ...body, name: kind, kind, mass: 0.55, radius, posX: x, velZ: speed, colorTemp: 3800, diskInnerMul: 0, diskOuterMul: 0 })!;
    engine.update(1 / 60);
    return { engine, star };
  }

  // The grid reads a ball of two cells and a ball of one cell very differently.
  it.each([1.8, 0.9])('keeps a fresh tear of a star of radius %f as bright as its mass', (radius) => {
    const { engine, star } = tear(radius);
    const p = engine.particles, column = new TornColumn(p.capacity);
    let mass = 0, drawnMass = 0;
    for (let i = 0; i < p.count; i++) {
      if (p.donor[i] !== star.id) continue;
      mass += p.mass[i]!;
      drawnMass += column.mass(p, i, engine.donorDensity);
    }
    expect(star.active).toBe(false);
    expect(mass).toBeCloseTo(0.55, 2);
    // A ball of one cell reads up to 11% differently as it crosses cell edges (measured).
    expect(drawnMass / mass).toBeGreaterThan(0.85);
    expect(drawnMass / mass).toBeLessThan(1.15);
  });

  /** A star that falls in from outside its Roche limit sheds about a third of its gas before it breaks up. */
  it('reads the debris of the break-up, not the parcels shed before it', () => {
    const { engine, star } = tear(1.8, 13, 0.5);
    const p = engine.particles;
    const slots = () => Array.from({ length: p.count }, (_, i) => i).filter((i) => p.donor[i] === star.id);
    let shed = new Set<number>();
    for (let n = 0; n < 4000 && star.active; n++) {
      shed = new Set(slots());
      engine.update(1 / 60);
    }
    expect(shed.size).toBeGreaterThan(0);
    for (let n = 0; n < 3; n++) engine.update(1 / 60);
    const column = new TornColumn(p.capacity);
    let mass = 0, drawnMass = 0;
    for (const i of slots().filter((i) => !shed.has(i))) {
      mass += p.mass[i]!;
      drawnMass += column.mass(p, i, engine.donorDensity);
    }
    expect(mass).toBeGreaterThan(0.2);
    expect(drawnMass / mass).toBeGreaterThan(0.98);
    expect(drawnMass / mass).toBeLessThan(1.02);
  }, 60_000);

  it('leaves the gas of a torn planet as it is', () => {
    const { engine, star } = tear(0.7, 1.75, 1.2, 'planet');
    for (let n = 0; n < 5; n++) engine.update(1 / 60);
    expect(engine.particles.donor.includes(star.id)).toBe(true);
    expect(star.active).toBe(false);
    expect(engine.donorDensity.size).toBe(0);
  });

  it('keeps the reference with the gas mass slider and drops it with the scene', () => {
    const { engine, star } = tear(1.8);
    const fresh = engine.donorDensity.get(star.id)!;
    engine.scaleGasMass(0.5);
    expect(engine.donorDensity.get(star.id)).toBeCloseTo(fresh / 2, 9);
    engine.reset();
    expect(engine.donorDensity.size).toBe(0);
  });

  it('keeps the last column while the grid has no density, and starts a newborn parcel whole', () => {
    const p = torn(FRESH / 27), column = new TornColumn(1);
    expect(drawn(p, column)).toBeCloseTo(1 / 9, 4);
    p.density[0] = -1; // merged, or a slider moved while paused
    expect(drawn(p, column)).toBeCloseTo(1 / 9, 4);
    p.age[0] = 0;
    expect(drawn(p, column)).toBe(1);
  });

  it('thickens compressed gas by the same law, and keeps it whole before the grid knows it', () => {
    expect(drawn(torn(8 * FRESH))).toBeCloseTo(4, 4);
    expect(drawn(torn(-1))).toBe(1);
  });

  it.each(['disk gas', 'a Roche-lobe stream'])('does not change %s, which no body tore off', (gas) => {
    const p = torn(FRESH / 1000);
    // The engine gives the stream from the inner Lagrange point no donor (engine.ts).
    if (gas === 'disk gas') p.flags[0] = PARTICLE_FLAG_ALIVE;
    else p.donor[0] = 0;
    expect(drawn(p)).toBe(1);
  });
});
