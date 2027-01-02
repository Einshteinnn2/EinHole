/**
 * The mass of the gas does not depend on the device that holds it: every parcel carries its own
 * mass, so a gas seeded again on a new device weighs what the lost one did.
 * Source: https://arxiv.org/abs/1012.1885 (Price 2012: each particle carries its mass)
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhysicsEngine } from '../../physics/engine.ts';
import { loadScenePreset } from '../../scenes/presets.ts';
import { GasLayer } from './gasLayer.ts';
import { GpuGas } from './gpuGas.ts';
import { GAS_STRIDE } from './seed.ts';

describe('gas mass and a lost graphics device', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('the new device gets the same gas mass', async () => {
    const masses: number[] = [];
    let lose = () => {};
    vi.spyOn(GpuGas, 'create').mockImplementation(async () => ({
      lost: new Promise<void>((done) => (lose = done)),
      error: null,
      load: (data: Float32Array) => {
        let mass = 0;
        for (let i = 7; i < data.length; i += GAS_STRIDE) mass += Math.abs(data[i]!);
        masses.push(mass);
      },
      step: () => {}, render: () => {}, destroy: () => {}, read: async () => new Float32Array(),
      takeFallen: () => [], takeRing: () => null, takePush: () => [],
    }) as unknown as GpuGas);
    vi.stubGlobal('document', { createElement: () => ({ style: {}, remove: () => {} }) });
    const task = () => new Promise((done) => setTimeout(done, 5));
    const layer = new GasLayer({ after: () => {} } as unknown as HTMLCanvasElement);
    await task();
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'binary', 2_000);
    const draw = () => layer.frame(engine, {} as never, []);
    draw();
    await task();
    expect(draw()).toBe(true);
    const before = masses.at(-1)!;
    const loads = masses.length;
    lose();
    await task();
    expect(draw()).toBe(true);
    expect(masses.length).toBeGreaterThan(loads);
    expect(before).toBeGreaterThan(0);
    expect(masses.at(-1)! / before).toBeCloseTo(1, 2);
  });
});
