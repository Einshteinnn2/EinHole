/**
 * @law Nothing turns a body or gas without a force. Past the edge of the scene gravity still acts;
 *      only what has escape energy (v²/2 > GM/r) never comes back, and is dropped.
 * Source: https://doi.org/10.1017/CBO9781139174817 (Murray & Dermott 2000, chapter 2: the two-body
 *         energy v²/2 − GM/r decides between a closed orbit and escape).
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { SCENE_RADIUS } from './types.ts';

const MASS = 25;
/** Escape speed at the edge of the scene. */
const ESCAPE = Math.sqrt((2 * MASS) / SCENE_RADIUS);

/** One hole at the centre; a star and a parcel just inside the edge, moving outwards at `speed`. */
function atTheEdge(speed: number) {
  const engine = new PhysicsEngine(), p = engine.particles;
  const common = {
    radius: 1, posY: 0, posZ: 0, velY: 0, velZ: 0, colorTemp: 6000,
    diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 3, diskOuterMul: 8, spin: 0,
  };
  engine.addBody({ ...common, name: 'hole', kind: 'black_hole', mass: MASS, posX: 0, velX: 0 });
  const star = engine.addBody({ ...common, name: 'star', kind: 'star', mass: 1e-6, posX: SCENE_RADIUS - 0.01, velX: speed })!;
  p.setParticle(0, 0, SCENE_RADIUS - 0.01, 0, 0, speed, 0, 3500, 0.01);
  engine.initializeState();
  for (let i = 0; i < 60; i++) engine.step(engine.config.fixedDt);
  return { engine, p, star };
}

describe('the edge of the scene', () => {
  it('lets bound bodies and gas cross it, slowed only by gravity', () => {
    const speed = 0.5 * ESCAPE, seconds = 60 * new PhysicsEngine().config.fixedDt;
    const { p, star } = atTheEdge(speed);
    const expected = speed - (MASS / SCENE_RADIUS ** 2) * seconds;
    expect(star.posX).toBeGreaterThan(SCENE_RADIUS);
    expect(star.velX).toBeCloseTo(expected, 5);
    expect(p.posY[0]).toBeGreaterThan(SCENE_RADIUS);
    expect(p.velY[0]).toBeCloseTo(expected, 5);
  });

  it('drops what can never come back instead of turning it', () => {
    const { engine, p, star } = atTheEdge(2 * ESCAPE);
    expect(star.active).toBe(false);
    expect(p.aliveCount).toBe(0);
    expect(engine.absorbedTotal).toBe(0);
  });

  it('judges escape relative to the centre of mass, so a system drifting out stays whole', () => {
    const engine = new PhysicsEngine(), p = engine.particles;
    const drift = 3 * ESCAPE, x = SCENE_RADIUS + 5;
    const common = {
      radius: 1, posY: 0, posZ: 0, velX: drift, velY: 0, colorTemp: 6000,
      diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 3, diskOuterMul: 8, spin: 0,
    };
    const hole = engine.addBody({ ...common, name: 'hole', kind: 'black_hole', mass: MASS, posX: 0, velZ: 0 })!;
    const star = engine.addBody({ ...common, name: 'star', kind: 'star', mass: 1, posX: 20, velZ: 1.1 })!;
    hole.posX = x; star.posX = x + 20;
    p.setParticle(0, x, 0, 10, drift - 1.5, 0, 0, 3500, 0.01);
    engine.initializeState();
    for (let i = 0; i < 60; i++) engine.step(engine.config.fixedDt);
    expect([hole.active, star.active, p.aliveCount]).toEqual([true, true, 1]);
  });

  it('keeps a lone hole, which has nothing to escape from', () => {
    const engine = new PhysicsEngine();
    const hole = engine.addBody({
      name: 'hole', kind: 'black_hole', mass: MASS, radius: 1, posX: SCENE_RADIUS - 0.01, posY: 0, posZ: 0,
      velX: 7, velY: 0, velZ: 0, colorTemp: 6000,
      diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 3, diskOuterMul: 8, spin: 0,
    })!;
    engine.initializeState();
    for (let i = 0; i < 60; i++) engine.step(engine.config.fixedDt);
    expect(hole.active).toBe(true);
    expect(hole.velX).toBe(7);
  });

  it('keeps a bare gas cloud that its own gas binds', () => {
    const engine = new PhysicsEngine(), p = engine.particles;
    p.setParticle(0, SCENE_RADIUS + 5, 0, 0, 0.5, 0, 0, 3500, 10);
    p.setParticle(1, SCENE_RADIUS - 5, 0, 0, -0.5, 0, 0, 3500, 10);
    engine.initializeState();
    for (let i = 0; i < 60; i++) engine.step(engine.config.fixedDt);
    expect(p.aliveCount).toBe(2);
  });

  it('keeps gas that a far light star holds', () => {
    const engine = new PhysicsEngine(), p = engine.particles;
    const common = {
      radius: 0.1, posY: 0, posZ: 0, velY: 0, velZ: 0, colorTemp: 6000,
      diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 3, diskOuterMul: 8, spin: 0,
    };
    engine.addBody({ ...common, name: 'hole', kind: 'black_hole', mass: MASS, posX: 0, velX: 0 });
    engine.addBody({ ...common, name: 'star', kind: 'star', mass: 1, posX: SCENE_RADIUS - 2, velX: 0 });
    // One unit outside the star, moving away at less than its escape speed there.
    p.setParticle(0, SCENE_RADIUS - 1, 0, 0, 1, 0, 0, 3500, 1e-6);
    p.posX[0] = SCENE_RADIUS + 0.001;
    engine.bodies[1].posX = SCENE_RADIUS - 1;
    engine.initializeState();
    for (let i = 0; i < 10; i++) engine.step(engine.config.fixedDt);
    expect(p.aliveCount).toBe(1);
  });
});
