/**
 * @law Gas from the inner side of a circumbinary disk enters the cavity by gravity alone.
 *      Test particles start on circles about the centre of mass with the Keplerian speed of the
 *      total mass (D'Orazio, Haiman & MacFadyen 2013, section 3.1.1). The start radius, 1.5
 *      separations, is our choice: at 2 separations no particle reaches a hole in one period.
 *      Reference, restricted three-body problem outside the engine, mass ratio 2:3, 4000
 *      particles: 49 % come within 0.3 separations of a hole in one binary period.
 *      Tolerance 0.2: the engine holes use the Paczynski-Wiita force and move inward.
 *      The same model treats the gas as test particles: it feeds the jets, and does not change the
 *      mass or the orbit of a hole.
 * Source: https://doi.org/10.1093/mnras/stt1787
 */
import { describe, expect, it } from 'vitest';
import { loadScenePreset } from '../scenes/presets.ts';
import { PhysicsEngine } from './engine.ts';

const COUNT = 2000;

function binary() {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'binary', COUNT);
  engine.config.timeScale = 3;
  const [one, two] = engine.bodies;
  const total = one.mass + two.mass;
  const mean = (key: 'posX' | 'posZ' | 'velX' | 'velZ') => (one[key] * one.mass + two[key] * two.mass) / total;
  const a = Math.hypot(one.posX - two.posX, one.posZ - two.posZ);
  return { engine, one, two, total, a, mean };
}

describe('Gas supply of the common ring', () => {
  it('returns swallowed gas at 1.5 separations on a circle of the total mass', () => {
    const { engine, one, total, a, mean } = binary();
    const p = engine.particles;
    p.posX[0] = one.posX; p.posY[0] = one.posY; p.posZ[0] = one.posZ;
    p.velX[0] = one.velX; p.velY[0] = one.velY; p.velZ[0] = one.velZ;
    const before = p.aliveCount;
    engine.update(1 / 60);
    const x = p.posX[0] - mean('posX'), z = p.posZ[0] - mean('posZ');
    const vx = p.velX[0] - mean('velX'), vz = p.velZ[0] - mean('velZ');
    expect(p.aliveCount).toBe(before);
    expect(Math.hypot(x, z) / a).toBeCloseTo(1.5, 1);
    expect(Math.hypot(vx, vz) / Math.sqrt((engine.config.G * total) / Math.hypot(x, z))).toBeCloseTo(1, 1);
  });

  it('counts the swallowed gas for the jet and adds no weight to the hole', () => {
    const { engine, one } = binary();
    const p = engine.particles;
    const drop = () => {
      p.posX[0] = one.posX; p.posY[0] = one.posY; p.posZ[0] = one.posZ;
      p.velX[0] = one.velX; p.velY[0] = one.velY; p.velZ[0] = one.velZ;
      engine.update(1 / 60);
    };
    // The first fall is gas of the scene; the slot then holds supplied gas.
    drop();
    const mass = one.mass, eaten = one.absorbedCount;
    drop();
    expect(one.absorbedCount).toBeGreaterThan(eaten);
    expect(engine.jetPower(one.id)).toBeGreaterThan(0);
    expect(one.mass).toBe(mass);
  });

  it('lets about half of that gas reach a hole within one binary period', () => {
    const { engine, one, two, total, a, mean } = binary();
    engine.config.ringSupply = false;
    const p = engine.particles, G = engine.config.G;
    const radius = 1.5 * a;
    for (let i = 0; i < p.count; i++) {
      const angle = (2 * Math.PI * i) / p.count, speed = Math.sqrt((G * total) / radius);
      p.posX[i] = mean('posX') + radius * Math.cos(angle); p.posY[i] = 0; p.posZ[i] = mean('posZ') + radius * Math.sin(angle);
      p.velX[i] = mean('velX') - speed * Math.sin(angle); p.velY[i] = 0; p.velZ[i] = mean('velZ') + speed * Math.cos(angle);
    }
    // The ring turns the same way as the pair.
    const turn = Math.sign((two.posX - one.posX) * (two.velZ - one.velZ) - (two.posZ - one.posZ) * (two.velX - one.velX));
    if (turn < 0) for (let i = 0; i < p.count; i++) {
      p.velX[i] = 2 * mean('velX') - p.velX[i]; p.velZ[i] = 2 * mean('velZ') - p.velZ[i];
    }
    engine.initializeState();
    const period = 2 * Math.PI * Math.sqrt(a ** 3 / (G * total));
    const fed = new Set<number>();
    while (engine.simTime < period) {
      engine.update(1 / 30);
      for (let i = 0; i < p.count; i++) {
        const near = [one, two].some((h) => Math.hypot(p.posX[i] - h.posX, p.posZ[i] - h.posZ) < 0.3 * a);
        if (near) fed.add(i);
      }
    }
    expect(fed.size / p.count).toBeGreaterThan(0.29);
    expect(fed.size / p.count).toBeLessThan(0.69);
  });
});
