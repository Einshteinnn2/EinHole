/**
 * @law Black hole pair: a circular orbit shrinks by gravitational waves in
 *      t = 5 c⁵ (a0⁴ − a1⁴) / (256 G³ m1 m2 M); equal non-spinning holes merge and keep 0.95162 M.
 * Source: https://doi.org/10.1103/PhysRev.136.B1224 (Peters 1964)
 * Source: https://arxiv.org/abs/0810.1767 (Scheel et al. 2009, numerical relativity)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';

function pair(m1: number, m2: number, a0: number) {
  const engine = new PhysicsEngine({ enableGravitationalWaves: true, softening: 0 });
  engine.reset(1);
  const M = m1 + m2, v = Math.sqrt(M / a0);
  const a = hole(engine, m1, (-a0 * m2) / M, (-v * m2) / M), b = hole(engine, m2, (a0 * m1) / M, (v * m1) / M);
  engine.initializeState();
  const separation = () => Math.hypot(a.posX - b.posX, a.posZ - b.posZ);
  return { engine, a, separation };
}

describe('black hole pair', () => {
  it.each([[16, 8], [12, 12]])('masses %d and %d spiral in at the Peters rate', (m1, m2) => {
    const a0 = 14, a1 = 0.6 * a0, c = 5;
    const { engine, separation } = pair(m1, m2, a0);
    let steps = 0;
    while (separation() > a1 && steps < 120 * 3000) { engine.step(engine.config.fixedDt); steps++; }
    const ratio = steps / 120 / ((5 * c ** 5 * (a0 ** 4 - a1 ** 4)) / (256 * m1 * m2 * (m1 + m2)));
    console.log('inspiral time, engine / Peters', ratio);
    // 0.3%: the formula is orbit-averaged and leading order; measured 0.03% and 0.15%.
    expect(Math.abs(ratio - 1)).toBeLessThan(0.003);
  }, 60_000);

  it('equal holes keep the numerical-relativity share of their mass', () => {
    const { engine, a } = pair(12, 12, 14);
    for (let i = 0; i < 120 * 3000 && !engine.mergers; i++) engine.step(engine.config.fixedDt);
    console.log('final mass / initial', a.mass / 24, '(numerical relativity 0.95162)');
    expect(engine.mergers).toBe(1);
    // 0.02%: the fit for any mass ratio misses this run by 0.008%.
    expect(Math.abs(a.mass / 24 - 0.95162)).toBeLessThan(2e-4);
  }, 60_000);
});
