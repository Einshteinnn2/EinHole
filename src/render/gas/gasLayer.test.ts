import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhysicsEngine } from '../../physics/engine.ts';
import { loadScenePreset } from '../../scenes/presets.ts';
import { GasLayer } from './gasLayer.ts';
import { GpuGas, type GasHole, type GasModel } from './gpuGas.ts';
import { GAS_STRIDE } from './seed.ts';

describe('what the gas layer hands the graphics card', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('the particle slider, the disk feed switch and each disk axis turned with the spin', async () => {
    const gas = { load: vi.fn(), step: vi.fn(), render: vi.fn(), error: false };
    vi.spyOn(GpuGas, 'create').mockResolvedValue(gas as unknown as GpuGas);
    vi.stubGlobal('document', { createElement: () => ({ style: {} }) });
    const layer = new GasLayer({ after: () => {} } as unknown as HTMLCanvasElement);
    await Promise.resolve();
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'tidal_collision', 40_000);
    const holes = engine.bodies.filter((b) => b.kind === 'black_hole');
    holes[1].spin = -Math.abs(holes[1].spin);
    for (const feed of [false, true]) {
      engine.config.enableAccretionFeed = feed;
      layer.frame(engine, {} as never, []);
      const [sent, , model] = gas.step.mock.lastCall as [GasHole[], number, GasModel];
      expect(model.feed).toBe(feed);
      expect(sent[1].disk![1]).toBe(-holes[1].diskNormalY);
      expect(sent[0].disk![1]).toBe(holes[0].diskNormalY);
    }
    expect(gas.load.mock.calls[0][0].length).toBe(160_000 * GAS_STRIDE);
  });
});
