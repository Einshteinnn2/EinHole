/**
 * Leapfrog stays symplectic only with a fixed time step, so faster time must
 * come from more steps of the same size.
 *
 * Source: https://arxiv.org/abs/astro-ph/9710043
 */
import { describe, expect, it } from 'vitest';
import { loadScenePreset } from '../scenes/presets.ts';
import { PhysicsEngine } from './engine.ts';

const FRAMES = 60;

function scene(timeScale: number, stepMs: number) {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'binary', 8000);
  engine.initializeState();
  engine.config.timeScale = timeScale;
  let ms = 0;
  engine.now = () => ms;
  const step = engine.step.bind(engine);
  engine.step = (dt) => { ms += stepMs; step(dt); };
  return engine;
}

/** Simulated seconds in one second of 60 frames. */
function rate(engine: PhysicsEngine): number {
  const from = engine.simTime;
  for (let i = 0; i < FRAMES; i++) engine.update(1 / 60);
  return engine.simTime - from;
}

describe('time speed', () => {
  it('is reached at every setting while the device has time for the steps', () => {
    for (const speed of [1, 3, 6, 10]) expect(rate(scene(speed, 0.1))).toBeGreaterThan(speed * 0.98);
  });

  it('keeps at least six steps a frame on a slow device', () => {
    expect(rate(scene(10, 5))).toBeCloseTo(3, 1);
  });

  it('changes the number of steps, never their size or their result', () => {
    const fast = scene(10, 0.1);
    for (let i = 0; i < 6; i++) fast.update(1 / 60);
    const manual = scene(10, 0.1);
    for (let i = 0; i < fast.stepCount; i++) manual.step(manual.config.fixedDt);
    expect(manual.simTime).toBe(fast.simTime);
    expect(manual.bodies.map((b) => [b.posX, b.velZ])).toEqual(fast.bodies.map((b) => [b.posX, b.velZ]));
    expect(manual.particles.posX.slice(0, 8000)).toEqual(fast.particles.posX.slice(0, 8000));
  });
});
