import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhysicsEngine } from '../../physics/engine.ts';
import { loadScenePreset } from '../../scenes/presets.ts';
import { GasLayer } from './gasLayer.ts';
import { GpuGas, type GasHole, type GasModel } from './gpuGas.ts';
import { GAS_STRIDE } from './seed.ts';

async function start(particles: number) {
  const gas = { load: vi.fn(), step: vi.fn(), render: vi.fn(), destroy: vi.fn(), error: false };
  vi.spyOn(GpuGas, 'create').mockResolvedValue(gas as unknown as GpuGas);
  vi.stubGlobal('document', { createElement: () => ({ style: {}, remove: () => {} }) });
  const layer = new GasLayer({ after: () => {} } as unknown as HTMLCanvasElement);
  await Promise.resolve();
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'tidal_collision', particles);
  return { gas, layer, engine };
}

describe('what the gas layer hands the graphics card', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('one slow window at the default slider halves the parcels', async () => {
    const { gas, layer, engine } = await start(25_000);
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    // 10 frames a second through the warm-up and one window, then one frame to reseed.
    for (let i = 0; i <= 52; i++, now += 100) layer.frame(engine, {} as never, []);
    expect(gas.load.mock.calls.map(([data]) => data.length / GAS_STRIDE)).toEqual([100_000, 50_000]);
  });

  it('no gas is left over a scene without holes', async () => {
    const { layer, engine } = await start(25_000);
    expect(layer.frame(engine, {} as never, [])).toBe(true);
    engine.bodies.length = 0;
    expect(layer.frame(engine, {} as never, [])).toBe(false);
  });

  it('the particle slider, the disk feed switch and each disk axis turned with the spin', async () => {
    const { gas, layer, engine } = await start(40_000);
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
