/**
 * Choosing the step adaptively can cost leapfrog its symplectic behaviour, so
 * the step stays fixed and faster time changes only the number of steps.
 *
 * Source: https://arxiv.org/abs/astro-ph/9710043
 */
import { describe, expect, it } from 'vitest';
import { loadScenePreset } from '../scenes/presets.ts';
import { PhysicsEngine } from './engine.ts';

const FRAMES = 60;

function scene(timeScale: number, stepMs: number, everyThirtieth = stepMs) {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'binary', 8000);
  engine.initializeState();
  engine.config.timeScale = timeScale;
  let ms = 0, steps = 0;
  engine.now = () => ms;
  const step = engine.step.bind(engine);
  engine.step = (dt) => { ms += ++steps % 30 ? stepMs : everyThirtieth; step(dt); };
  return engine;
}

/** Simulated seconds in one second of 60 frames, after one second to measure the device. */
function rate(engine: PhysicsEngine): number {
  for (let i = 0; i < FRAMES; i++) engine.update(1 / 60);
  const from = engine.simTime;
  for (let i = 0; i < FRAMES; i++) engine.update(1 / 60);
  return engine.simTime - from;
}

describe('time speed', () => {
  it('is reached at every setting while the device has time for the steps', () => {
    for (const speed of [1, 3, 6, 10]) expect(rate(scene(speed, 0.1))).toBeGreaterThan(speed * 0.98);
  });

  it('keeps six steps a frame on a slow device, as before', () => {
    expect(rate(scene(10, 5))).toBeCloseTo(3, 1);
    expect(rate(scene(10, 1, 30))).toBeCloseTo(3, 1);
  });

  it('spends about 12 ms a frame on average when the cost comes in bursts', () => {
    const engine = scene(10, 0.05, 20);
    const reached = rate(engine);
    const from = engine.now();
    for (let i = 0; i < FRAMES; i++) engine.update(1 / 60);
    expect(reached).toBeGreaterThan(5);
    expect((engine.now() - from) / FRAMES).toBeLessThan(13);
  });

  it('changes the number of steps, never their size or their result', () => {
    const fast = scene(10, 0.1);
    for (let i = 0; i < 30; i++) fast.update(1 / 60);
    const manual = scene(10, 0.1);
    for (let i = 0; i < fast.stepCount; i++) manual.step(manual.config.fixedDt);
    expect(manual.simTime).toBe(fast.simTime);
    expect(manual.bodies.map((b) => [b.posX, b.velZ])).toEqual(fast.bodies.map((b) => [b.posX, b.velZ]));
    expect(manual.particles.posX.slice(0, 8000)).toEqual(fast.particles.posX.slice(0, 8000));
  });
});

describe('a cloud without bodies', () => {
  const cloud = () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'cloud', 8000);
    engine.initializeState();
    return engine;
  };

  // Nothing pushes the gas between two gas kicks, so one long drift equals many short ones.
  it('drifts its gas only at the gas kicks, to the same positions', () => {
    const late = cloud(), always = cloud();
    // Collisions sort parcels into cells, so a rounding difference changes who meets whom.
    for (const engine of [late, always]) (engine as unknown as { collisions: { apply(): void } }).collisions.apply = () => {};
    (always as unknown as { pairStride: number }).pairStride = 1;
    late.step(late.config.fixedDt);
    always.step(always.config.fixedDt);
    expect(late.gasLag).toBeCloseTo(late.config.fixedDt, 12);
    for (let i = 1; i < 120; i++) { late.step(late.config.fixedDt); always.step(always.config.fixedDt); }
    let worst = 0;
    for (const axis of ['posX', 'posY', 'posZ', 'velX', 'velY', 'velZ'] as const)
      for (let i = 0; i < 8000; i++) worst = Math.max(worst, Math.abs(late.particles[axis][i] - always.particles[axis][i]));
    expect(worst).toBeLessThan(1e-3);
  });
});
