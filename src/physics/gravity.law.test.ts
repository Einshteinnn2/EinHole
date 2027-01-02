/**
 * @law One gravity: in the CPU engine bodies, gas and the trajectory preview are pulled by one function, and a
 *      hole of radius rs pulls by Paczynski-Wiita, a = GM / (r − rs)²; without a horizon it is
 *      Newton's a = GM / r².
 * Source: https://arxiv.org/abs/0904.0913 (Abramowicz 2009)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';

const MASS = 25, RS = 2, R = 11; // G = 1, c = 5

describe.each([
  ['Paczynski-Wiita', true, MASS / (R - RS) ** 2],
  ['Newton', false, MASS / R ** 2],
])('one gravity, %s', (_, usePaczynskiWiita, expected) => {
  it('pulls a planet and a gas parcel alike', () => {
    const engine = new PhysicsEngine({ usePaczynskiWiita, softening: 0 });
    engine.reset(1);
    hole(engine, MASS, 0, 0);
    const planet = engine.addBody({
      name: 'probe', kind: 'planet', mass: 1e-9, radius: 0.1, posX: R, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0,
      diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 0, diskOuterMul: 0, colorTemp: 3000, spin: 0,
    })!;
    engine.particles.setParticle(0, -R, 0, 0, 0, 0, 0, 6000, 0);
    engine.initializeState();
    expect(-planet.accX).toBeCloseTo(expected, 6);
    expect(engine.particles.accX[0]).toBeCloseTo(expected, 5);
  });

  it('holds the matching potential energy', () => {
    const engine = new PhysicsEngine({ usePaczynskiWiita, softening: 0 });
    engine.reset(1);
    hole(engine, MASS, 0, 0);
    engine.addBody({
      name: 'probe', kind: 'planet', mass: 1e-3, radius: 0.1, posX: R, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0,
      diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 0, diskOuterMul: 0, colorTemp: 3000, spin: 0,
    });
    const depth = MASS / (usePaczynskiWiita ? R - RS : R); // the potential whose slope is the pull above
    expect(engine.computeMetrics().potentialEnergy).toBeCloseTo(-1e-3 * depth, 9);
  });

  it('pulls the trajectory preview alike', () => {
    const engine = new PhysicsEngine({ usePaczynskiWiita, softening: 0 });
    engine.reset(1);
    hole(engine, MASS, 0, 0);
    const dt = 1e-3;
    const path = engine.predictTrajectory({ posX: R, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0, mass: 1e-9, kind: 'planet' }, 100, dt);
    const fallen = R - path[path.length - 3];
    expect(path.length).toBe(3 * 101); // the start and 100 steps
    expect(fallen / (expected * (100 * dt) ** 2 / 2)).toBeCloseTo(1, 1);
  });
});
