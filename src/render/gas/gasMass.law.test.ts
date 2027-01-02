/**
 * The total mass of a gas made of particles does not depend on their number:
 * each particle carries M / N.
 * Source: https://arxiv.org/abs/1012.1885 (Price 2012, smoothed particle hydrodynamics)
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PARAMS_BYTES } from './gas.wgsl.ts';
import { GpuGas } from './gpuGas.ts';
import { GAS_STRIDE } from './seed.ts';

/** A card that only keeps what is written to its uniforms. */
async function card() {
  let params = new Float32Array();
  const noop = () => {};
  const pipeline = async () => ({ getBindGroupLayout: noop });
  const pass = { setPipeline: noop, setBindGroup: noop, dispatchWorkgroups: noop, end: noop };
  const device = {
    createBuffer: () => ({ destroy: noop }), createBindGroup: noop, createShaderModule: noop,
    createComputePipelineAsync: pipeline, createRenderPipelineAsync: pipeline,
    createCommandEncoder: () => ({ beginComputePass: () => pass, copyBufferToBuffer: noop, clearBuffer: noop, finish: noop }),
    addEventListener: noop, lost: new Promise(noop),
    queue: { submit: noop, writeBuffer: (_: unknown, __: number, data: ArrayBuffer) => {
      if (data.byteLength === PARAMS_BYTES) params = new Float32Array(data);
    } },
  };
  vi.stubGlobal('GPUBufferUsage', {});
  vi.stubGlobal('navigator', { gpu: {
    requestAdapter: async () => ({ requestDevice: async () => device }),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  } });
  const gas = (await GpuGas.create())!;
  /** Mass of one parcel as the shaders get it. */
  return (count: number) => {
    gas.load(new Float32Array(count * GAS_STRIDE));
    gas.step([], 0.01);
    return params[38];
  };
}

describe('gas mass and the number of parcels', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('every count a device can get carries the same gas mass', async () => {
    const parcelMass = await card();
    // The counts a device can be given, and what the slider's minimum asks for.
    for (const count of [200_000, 100_000, 50_000, 25_000, 8_000]) expect(parcelMass(count) * count).toBeCloseTo(100_000, 0);
  });
});
