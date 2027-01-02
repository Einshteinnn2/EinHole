/**
 * @law A hole added to a scene with card gas changes the frame, not the gas: the gas keeps its
 *      positions and heat, its velocity takes the same Galilean boost as the bodies, and the total
 *      mass is the old mass plus the disk of the new hole, at the same number of parcels.
 * Source: https://arxiv.org/abs/1012.1885 (Price 2012: each particle carries its mass)
 */
import { describe, expect, it, vi } from 'vitest';
import { PhysicsEngine } from '../../physics/engine.ts';
import { addDiskAround, loadScenePreset } from '../../scenes/presets.ts';
import { GpuGas } from './gpuGas.ts';
import { carryGas, GAS_STRIDE as S, seedGas } from './seed.ts';

const random = () => 0.5;
const masses = (data: Float32Array, sign: number) => {
  let sum = 0;
  for (let i = 0; i < data.length; i += S) if (data[i + 3] && data[i + 7] * sign > 0) sum += data[i + 7];
  return sum;
};

function thirdHole(count = 8_000) {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'tidal_collision', 2_000);
  const card = seedGas(engine, count, random);
  // The card moved on since the CPU copy was made: mark each parcel with its own height and heat.
  const thermal = new Float32Array(count * 4);
  for (let k = 0; k < count; k++) {
    card[k * S + 1] = 100 + k / 1024;
    thermal[k * 4 + 2] = k / 1024;
  }
  const first = engine.bodies[0];
  const hole = engine.addBody({ ...first, name: 'third', mass: 4, posX: 60, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 2 })!;
  let n = 1;
  addDiskAround(engine, hole, () => (n = (n * 48271) % 2147483647) / 2147483647);
  const velocity = [hole.velX, hole.velY, hole.velZ];
  engine.recentre();
  const boost = [velocity[0] - hole.velX, velocity[1] - hole.velY, velocity[2] - hole.velZ];
  return { engine, card, thermal, boost, hole };
}

describe('card gas carried over a new hole', () => {
  it('keeps position, heat and mass, and takes the boost of the bodies', () => {
    const { engine, card, thermal, boost, hole } = thirdHole();
    const slots = [...engine.thrown.slots];
    const added = slots.reduce((sum, i) => sum + engine.particles.mass[i], 0);
    const old = masses(card, 1);
    const carried = carryGas(engine, card, thermal, 1, random);
    const { data } = carried;
    expect(data.length).toBe(card.length);
    let kept = 0, young = 0;
    for (let i = 0; i < data.length; i += S) {
      if (!data[i + 3]) continue;
      if (data[i + 1] < 99) {
        young++;
        expect(Math.hypot(data[i] - hole.posX, data[i + 2] - hole.posZ)).toBeLessThan(20 * hole.radius);
        continue;
      }
      kept++;
      const k = Math.round((data[i + 1] - 100) * 1024);
      expect(data[i]).toBe(card[k * S]);
      expect(carried.thermal[(i / S) * 4 + 2]).toBe(thermal[k * 4 + 2]);
      for (let a = 0; a < 3; a++) expect(data[i + 4 + a]).toBeCloseTo(card[k * S + 4 + a] - boost[a], 4);
    }
    expect(Math.hypot(...boost)).toBeGreaterThan(0.1);
    expect(young).toBeGreaterThan(0);
    expect(kept + young).toBe(card.length / S);
    expect(masses(data, 1) / (old + added)).toBeCloseTo(1, 3);
    expect(engine.thrown.slots.size).toBe(0);
    expect(engine.thrown.vz).toBe(0);
  });

  it('a sleeping CPU copy is read and a dead card parcel is a free place', () => {
    const { engine, card, thermal } = thirdHole();
    const p = engine.particles;
    // The step of a frame runs before the gas: with card gas it puts the CPU copy to sleep again.
    engine.cardGas = true;
    engine.step(1 / 120);
    expect(engine.gasAsleep).toBe(true);
    // Drained parcels: the donor gives each back with the mass its place holds (MOVE).
    for (let k = 0; k < 4_000; k++) card[k * S + 3] = 0;
    const drained = new Set(card.filter((_, i) => i % S === 7 && !card[i - 4]));
    const old = masses(card, 1);
    const added = [...engine.thrown.slots].reduce((sum, i) => sum + p.mass[i], 0);
    const { data } = carryGas(engine, card, thermal, 2, random);
    // The gas slider doubled since the card was loaded: the card scales every mass by two itself.
    expect(masses(data, 1) / (old + added / 2)).toBeCloseTo(1, 3);
    let alive = 0;
    for (let i = 3; i < data.length; i += S) if (data[i]) alive++;
    expect(alive).toBeGreaterThan(4_000);
    expect(alive).toBeLessThan(card.length / S);
    for (let i = 0; i < data.length; i += S) if (!data[i + 3]) expect(drained.has(data[i + 7])).toBe(true);
  });

  it('the new disk is placed where its hole was when the card gas stopped', () => {
    const now = thirdHole(), then = thirdHole();
    const a = carryGas(now.engine, now.card, now.thermal, 1, random).data;
    const b = carryGas(then.engine, then.card, then.thermal, 1, random, 0.5).data;
    let moved = 0;
    for (let i = 0; i < a.length; i += S) {
      if (!a[i + 3] || a[i + 1] >= 99) continue;
      moved++;
      expect(b[i] - a[i]).toBeCloseTo(-0.5 * now.hole.velX, 3);
      expect(b[i + 2] - a[i + 2]).toBeCloseTo(-0.5 * now.hole.velZ, 3);
    }
    expect(moved).toBeGreaterThan(0);
  });

  it('thinning keeps the mass of weighing gas and of test gas apart', () => {
    const { engine, card, thermal } = thirdHole();
    card[7] = -0.5;
    const { data } = carryGas(engine, card, thermal, 1, random);
    expect(masses(data, -1)).toBeCloseTo(-0.5, 6);
  });

  it('old captures are not taken from the disk of the new hole', () => {
    const { engine, card, thermal, hole } = thirdHole();
    const added = [...engine.thrown.slots].reduce((sum, i) => sum + engine.particles.mass[i], 0);
    const old = masses(card, 1);
    engine.cardGas = true;
    engine.step(1 / 120);
    engine.gasFell(hole.id, added, added, 0, 0, 0);
    const { data } = carryGas(engine, card, thermal, 1, random);
    expect(masses(data, 1) / (old + added)).toBeCloseTo(1, 3);
  });

  it('two count readbacks never map the same buffer at once', async () => {
    let mapped = false, clashes = 0;
    const noop = () => {};
    const pipeline = async () => ({ getBindGroupLayout: noop });
    const device = {
      createBuffer: () => ({
        destroy: noop, unmap: () => { mapped = false; }, getMappedRange: () => new ArrayBuffer(4096),
        mapAsync: async () => { if (mapped) clashes++; mapped = true; },
      }),
      createBindGroup: noop, createShaderModule: noop, createComputePipelineAsync: pipeline, createRenderPipelineAsync: pipeline,
      createCommandEncoder: () => ({ copyBufferToBuffer: noop, clearBuffer: noop, finish: noop }),
      addEventListener: noop, lost: new Promise(noop), queue: { submit: noop, writeBuffer: noop },
    };
    vi.stubGlobal('GPUBufferUsage', {});
    vi.stubGlobal('GPUMapMode', {});
    vi.stubGlobal('navigator', { gpu: {
      requestAdapter: async () => ({ requestDevice: async () => device }),
      getPreferredCanvasFormat: () => 'bgra8unorm',
    } });
    const gas = (await GpuGas.create())!;
    await Promise.all([gas.settle(), gas.settle()]);
    vi.unstubAllGlobals();
    expect(clashes).toBe(0);
  });
});
