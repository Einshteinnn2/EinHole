import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhysicsEngine } from '../../physics/engine.ts';
import { addDiskAround, loadScenePreset } from '../../scenes/presets.ts';
import { GasLayer } from './gasLayer.ts';
import { GpuGas, type GasBody, type GasHole, type GasModel } from './gpuGas.ts';
import { GAS_STRIDE } from './seed.ts';

/** A layer over a fake card: a frame takes `fixed` ms and `per` ms for each 100 000 parcels. */
async function start(particles: number, { fixed = 0, per = 0, stall = 0 } = {}) {
  let now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  let count = 0, frames = 0, parcels = new Float32Array();
  const gas = {
    load: vi.fn((data: Float32Array) => { count = data.length / GAS_STRIDE; parcels = data.slice(); }),
    // The stall falls in the first timed window.
    step: vi.fn((..._args: unknown[]) => { now += fixed + (per * count) / 100_000 + (++frames === 3 ? stall : 0); }),
    render: vi.fn(), destroy: vi.fn(),
    read: vi.fn(async () => parcels.slice()), settle: vi.fn(async () => {}), readThermal: vi.fn(async () => new Float32Array(count * 4)), takeFallen: vi.fn(() => []), takeRing: vi.fn(() => null), takePush: vi.fn(() => []), error: '', lost: Promise.resolve(),
  };
  // Each device of the browser is an object of its own; they share the fake work.
  let device = gas, created = 0, resolveLost = () => {};
  vi.spyOn(GpuGas, 'create').mockImplementation(async () => {
    if (created++) device = { ...device };
    Object.assign(device, { error: '', lost: new Promise<void>((done) => (resolveLost = done)) });
    return device as unknown as GpuGas;
  });
  /** The browser takes the device away. */
  const lose = async () => {
    device.error = 'device lost: reset';
    resolveLost();
    await new Promise((done) => setTimeout(done));
  };
  vi.stubGlobal('document', { createElement: () => ({ style: {}, remove: () => {} }) });
  const layer = new GasLayer({ after: () => {} } as unknown as HTMLCanvasElement);
  await Promise.resolve();
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'tidal_collision', particles);
  /** The first frame measures the card; the scene's own frames follow. */
  const measured = async () => {
    expect(layer.frame(engine, {} as never, [])).toBe(false);
    // A failed read waits one task for the word that the device is lost.
    await new Promise((done) => setTimeout(done, 5));
    gas.load.mockClear();
  };
  return { gas, layer, engine, measured, lose, held: () => device, card: () => parcels, wait: (d: number) => { now += d; } };
}

describe('what the gas layer hands the graphics card', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('a card that fails gives the sleeping CPU parcels back in the same frame', async () => {
    const { layer, engine, measured, held } = await start(2_000);
    loadScenePreset(engine, 'binary', 2_000);
    await measured();
    expect(layer.frame(engine, {} as never, [])).toBe(true);
    engine.step(1 / 120);
    expect(engine.gasAsleep).toBe(true);
    Object.assign(held(), { error: 'out of memory' });
    expect(layer.frame(engine, {} as never, [])).toBe(false);
    expect(engine.gasAsleep).toBe(false);
  });

  it('a lost graphics device comes back without a page reload, also in a paused scene', async () => {
    const { gas, layer, engine, measured, lose } = await start(2_000);
    loadScenePreset(engine, 'binary', 2_000);
    await measured();
    expect(layer.frame(engine, {} as never, [])).toBe(true);
    const timed = gas.load.mock.calls[0]![0].length;
    gas.load.mockClear();
    // No frame: the loss alone asks for the new device, and for a frame in a paused scene.
    const drawn = vi.fn();
    vi.stubGlobal('dispatchEvent', drawn);
    await lose();
    expect(drawn).toHaveBeenCalled();
    expect(gas.destroy).toHaveBeenCalledTimes(1);
    expect(GpuGas.create).toHaveBeenCalledTimes(2);
    expect(layer.frame(engine, {} as never, [])).toBe(true);
    // The parcel count of the visit stays: a new device is not timed again.
    expect(gas.load.mock.calls.at(-1)![0].length).toBe(timed);
  });

  it('a device lost while the card is timed gives no verdict and comes back', async () => {
    const { gas, layer, engine, lose } = await start(2_000);
    loadScenePreset(engine, 'binary', 2_000);
    // The read fails first; the browser says "lost" a moment later.
    gas.read.mockImplementationOnce(async () => {
      queueMicrotask(() => void lose());
      throw new Error('mapAsync: device lost');
    });
    layer.frame(engine, {} as never, []);
    await new Promise((done) => setTimeout(done, 10));
    expect(GpuGas.create).toHaveBeenCalledTimes(2);
    // Timed again on the new device, then drawn.
    expect(layer.frame(engine, {} as never, [])).toBe(false);
    await new Promise((done) => setTimeout(done, 10));
    expect(layer.frame(engine, {} as never, [])).toBe(true);
  });

  it('the parcel count is set once at the start, and a later lag changes nothing', async () => {
    const { gas, layer, engine, measured, wait } = await start(25_000, { per: 24 });
    await measured();
    for (let i = 0; i < 100; i++, wait(100)) expect(layer.frame(engine, {} as never, [])).toBe(true);
    expect(gas.load.mock.calls.map(([data]) => data.length / GAS_STRIDE)).toEqual([50_000]);
  });

  it('a cost that does not grow with the parcels and one stall do not take the gas away', async () => {
    const { gas, layer, engine, measured } = await start(2_000, { fixed: 3, per: 4, stall: 500 });
    await measured();
    expect(layer.frame(engine, {} as never, [])).toBe(true);
    expect(gas.load.mock.calls[0][0].length).toBe(8_000 * GAS_STRIDE);
  });

  it('the card is timed on the step a two-hole scene takes, not a shorter one', async () => {
    const { gas, measured } = await start(25_000);
    await measured();
    expect(new Set(gas.step.mock.calls.map(([, dt]) => dt))).toEqual(new Set([0.1]));
  });

  it('a larger count that fails leaves the count that ran', async () => {
    const { gas, layer, engine, measured } = await start(25_000);
    // Three reads time 50 000; the next count fails.
    gas.read.mockResolvedValueOnce(new Float32Array()).mockResolvedValueOnce(new Float32Array())
      .mockResolvedValueOnce(new Float32Array()).mockRejectedValue(new Error('out of memory'));
    await measured();
    expect(layer.frame(engine, {} as never, [])).toBe(true);
    expect(gas.load.mock.calls[0][0].length).toBe(50_000 * GAS_STRIDE);
    expect(gas.destroy).not.toHaveBeenCalled();
  });

  it('a weak device keeps the fewest parcels, never none, for the whole scene', async () => {
    const { gas, layer, engine, measured, wait } = await start(25_000, { fixed: 40, per: 200 });
    await measured();
    for (let i = 0; i < 100; i++, wait(100)) expect(layer.frame(engine, {} as never, [])).toBe(true);
    expect(gas.load.mock.calls.map(([data]) => data.length / GAS_STRIDE)).toEqual([25_000]);
    expect(gas.destroy).not.toHaveBeenCalled();
  });

  it('gives what fell on the card to the engine, at the gas density of now', async () => {
    const { gas, layer, engine, measured } = await start(25_000);
    await measured();
    const fell = vi.spyOn(engine, 'gasFell');
    gas.takeFallen.mockReturnValue([{ id: 7, mass: 4, weighed: 2, px: 1, py: 0, pz: 0 }] as never);
    expect(layer.frame(engine, {} as never, [])).toBe(true);
    expect(engine.cardGas).toBe(true);
    expect(fell).toHaveBeenLastCalledWith(7, 4, 2, 1, 0, 0);
    // The density slider after the card was loaded.
    engine.scaleGasMass(3);
    layer.frame(engine, {} as never, []);
    expect(fell).toHaveBeenLastCalledWith(7, 12, 6, 3, 0, 0);
  });

  it('a browser that cannot run the gas keeps the disk of the CPU', async () => {
    const { gas, layer, engine, measured } = await start(25_000);
    gas.read.mockRejectedValue(new Error('no such card'));
    await measured();
    // False: the renderer then draws the disk parcels of the CPU.
    expect(layer.frame(engine, {} as never, [])).toBe(false);
    expect(gas.destroy).toHaveBeenCalled();
  });

  it('no gas is left over a scene without holes', async () => {
    const { layer, engine, measured } = await start(25_000);
    await measured();
    expect(layer.frame(engine, {} as never, [])).toBe(true);
    engine.bodies.length = 0;
    expect(layer.frame(engine, {} as never, [])).toBe(false);
  });

  it('stars and planets go to the card with the holes', async () => {
    const { gas, layer, engine, measured } = await start(25_000);
    await measured();
    const star = engine.bodies.find((b) => b.kind === 'black_hole')!;
    engine.addBody({ ...star, name: 'star', kind: 'star', mass: 3, radius: 1.5, posX: 20 });
    layer.frame(engine, {} as never, []);
    const [, , , solids] = gas.step.mock.lastCall as [GasHole[], number, GasModel, GasBody[]];
    expect(solids.map((b) => [b.mass, b.radius])).toEqual([[3 * engine.config.G, 1.5]]);
  });

  it('the particle slider, the disk feed switch and each disk axis turned with the spin', async () => {
    const { gas, layer, engine, measured } = await start(40_000);
    await measured();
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

  it('a scene change while the card is timed does not time empty parcels', async () => {
    const { gas, layer, engine } = await start(25_000);
    loadScenePreset(engine, 'gargantua', 25_000);
    layer.frame(engine, {} as never, []);
    loadScenePreset(engine, 'algol', 25_000);
    await new Promise((done) => setTimeout(done));
    expect(gas.load.mock.calls.length).toBeGreaterThan(0);
    expect(gas.load.mock.calls.every(([data]) => data.some((x) => x !== 0))).toBe(true);
  });

  /** A running pair scene, then a third hole thrown into it, as main.ts does it. */
  async function thrown() {
    const set = await start(2_000);
    const { layer, engine, measured } = set;
    await measured();
    expect(layer.frame(engine, {} as never, [])).toBe(true);
    for (let k = 0; k < 60; k++) engine.step(1 / 120);
    layer.frame(engine, {} as never, []);
    // Where the card has its gas now; the CPU copy still holds it where the card took over.
    for (let i = 1; i < set.card().length; i += GAS_STRIDE) set.card()[i] = 123;
    const hole = engine.addBody({ ...engine.bodies[0], name: 'third', mass: 4, posX: 60, posZ: 0, velZ: 2 })!;
    addDiskAround(engine, hole, Math.random);
    engine.recentre();
    engine.step(1 / 120);
    set.gas.load.mockClear();
    set.gas.step.mockClear();
    return set;
  }
  const done = () => new Promise((next) => setTimeout(next));

  it('a hole thrown into card gas does not rewind it', async () => {
    const { gas, layer, engine, card } = await thrown();
    // The read takes a moment: the card gas is drawn and does not step.
    expect(layer.frame(engine, {} as never, [])).toBe(true);
    expect(gas.load).not.toHaveBeenCalled();
    expect(gas.step).not.toHaveBeenCalled();
    await done();
    expect(layer.frame(engine, {} as never, [])).toBe(true);
    expect(gas.load).toHaveBeenCalledTimes(1);
    const kept = card().filter((y, i) => i % GAS_STRIDE === 1 && y === 123).length;
    expect(kept).toBeGreaterThan(card().length / GAS_STRIDE / 2);
    // The time of the wait is not lost.
    expect(gas.step.mock.lastCall![1]).toBeGreaterThan(0);
  });

  it('counts still on the card are brought back before the load, and a long wait is caught up', async () => {
    const { gas, layer, engine } = await thrown();
    const order: string[] = [];
    gas.settle.mockImplementation(async () => { order.push('settle'); });
    gas.load.mockImplementation(() => { order.push('load'); });
    gas.takeFallen.mockImplementation(() => { order.push('take'); return []; });
    layer.frame(engine, {} as never, []);
    // Half a second of scene time passes while the card answers.
    for (let k = 0; k < 60; k++) engine.step(1 / 120);
    await done();
    order.length = 0;
    gas.step.mockClear();
    layer.frame(engine, {} as never, []);
    expect(order).toEqual(['take', 'load']);
    expect(gas.settle).toHaveBeenCalled();
    const advanced = gas.step.mock.calls.reduce((sum, call) => sum + (call[1] as number), 0);
    expect(advanced).toBeGreaterThan(0.49);
  });

  it('each catch-up step gets the bodies where they were at its end', async () => {
    const { gas, layer, engine } = await thrown();
    layer.frame(engine, {} as never, []);
    for (let k = 0; k < 60; k++) engine.step(1 / 120);
    await done();
    gas.step.mockClear();
    layer.frame(engine, {} as never, []);
    const hole = engine.bodies.find((b) => b.name === 'third')!;
    const z = gas.step.mock.calls.map((call) => (call[0] as GasHole[]).find((h) => h.id === hole.id)!.z);
    expect(z.length).toBeGreaterThan(2);
    const now = hole.posZ + engine.frameLag * hole.velZ;
    let left = gas.step.mock.calls.reduce((sum, call) => sum + (call[1] as number), 0);
    gas.step.mock.calls.forEach((call, i) => {
      left -= call[1] as number;
      expect(z[i]).toBeCloseTo(now - left * hole.velZ, 5);
    });
  });

  it('counts from before recentre() reach the bodies in the new frame', async () => {
    const { gas, layer, engine } = await thrown();
    const fell = vi.spyOn(engine, 'gasFell');
    const { vx, vy, vz } = engine.thrown;
    gas.takeFallen.mockReturnValueOnce([{ id: 1, mass: 2, weighed: 2, px: 10, py: 0, pz: 10 }] as never);
    layer.frame(engine, {} as never, []);
    expect(fell).toHaveBeenCalledWith(1, 2, 2, 10 - 2 * vx, -2 * vy, 10 - 2 * vz);
  });

  it('a push during the read reaches the card after it', async () => {
    const { gas, layer, engine } = await thrown();
    const impulse = vi.fn();
    Object.assign(gas, { impulse });
    layer.frame(engine, {} as never, []);
    engine.applyImpulse({ x: 0, y: 0, z: 0, radius: 5, strength: 1, mode: 'repel' });
    layer.frame(engine, {} as never, []);
    await done();
    layer.frame(engine, {} as never, []);
    expect(impulse).toHaveBeenCalledTimes(1);
  });

  it('a scene loaded during the read gets its own gas', async () => {
    const { gas, layer, engine } = await thrown();
    layer.frame(engine, {} as never, []);
    loadScenePreset(engine, 'binary', 2_000);
    layer.frame(engine, {} as never, []);
    await done();
    layer.frame(engine, {} as never, []);
    expect(gas.load).toHaveBeenCalledTimes(1);
    expect(gas.load.mock.calls[0][0].includes(123)).toBe(false);
  });
});
