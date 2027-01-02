/**
 * Fewer particles, longer smoothing length: h = eta (m / rho)^(1/nu), so h grows
 * as N^(-1/nu). The drawn gas is a thin disk seen as a surface: nu = 2 (our choice:
 * SPLASH takes the number of dimensions of the particle set).
 * The same gas then covers the same screen area and gives the same light.
 * Source: https://arxiv.org/abs/0709.0832 (Price 2007, SPLASH)
 */
import { Matrix4, Vector3 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GpuGas } from './gpuGas.ts';
import { GAS_STRIDE } from './seed.ts';

/** A card that only keeps the view uniform. */
async function card(scale?: number, clientWidth = 390, clientHeight = 844) {
  let view = new Float32Array();
  let vertices = 0;
  const noop = () => {};
  const pipeline = async () => ({ getBindGroupLayout: noop });
  const pass = { setPipeline: noop, setBindGroup: noop, draw: (n: number) => void (vertices ||= n), end: noop };
  const device = {
    createBuffer: () => ({ destroy: noop }), createBindGroup: () => ({}), createShaderModule: noop,
    createTexture: () => ({ createView: noop, destroy: noop }),
    createComputePipelineAsync: pipeline, createRenderPipelineAsync: pipeline,
    createCommandEncoder: () => ({ beginRenderPass: () => pass, finish: noop }),
    addEventListener: noop, lost: new Promise(noop),
    queue: { submit: noop, writeBuffer: (_: unknown, __: number, data: Float32Array) => {
      if (data.length === 84) view = data.slice();
    } },
  };
  vi.stubGlobal('GPUBufferUsage', {});
  vi.stubGlobal('GPUTextureUsage', {});
  vi.stubGlobal('navigator', { gpu: {
    requestAdapter: async () => ({ requestDevice: async () => device }),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  } });
  const canvas = {
    width: 0, height: 0, clientWidth, clientHeight,
    getContext: () => ({ configure: noop, getCurrentTexture: () => ({ createView: noop }) }),
  };
  const gas = (await GpuGas.create(canvas as unknown as HTMLCanvasElement, scale))!;
  /** Half height of a point and the light factor of one parcel, as the shader gets them. */
  return (count: number) => {
    gas.load(new Float32Array(count * GAS_STRIDE));
    gas.render({
      viewProjection: new Matrix4().elements, camera: new Vector3(), size: 1, brightness: 1,
      temperature: 0, doppler: 0, occluders: [],
    }, []);
    return { size: view[37], light: view[38], pixels: [canvas.width, canvas.height], vertices };
  };
}

describe('drawn point and the number of parcels', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a weak device draws wider points: same covered area, same total light', async () => {
    const drawn = await card();
    const full = drawn(100_000);
    for (const count of [50_000, 25_000, 8_000]) {
      const { size, light } = drawn(count);
      // 25 000 is the fewest a device gets; below it the point stops growing.
      expect(size / full.size).toBeCloseTo(Math.sqrt(100_000 / Math.max(25_000, count)), 4);
      // The light of one parcel grows as the square of its width.
      expect((count * light * size ** 2) / (100_000 * full.light * full.size ** 2)).toBeCloseTo(1, 4);
    }
  });

  it('a smaller drawing buffer keeps the point on the screen and fills a quarter of the pixels', async () => {
    const full = (await card(1, 1920, 870))(100_000), half = (await card(0.5, 1920, 870))(100_000);
    expect(half.pixels).toEqual([960, 435]);
    // A phone keeps every pixel: there the stretch was seen (blind comparison, 2027-01-01).
    expect((await card(0.5))(100_000).pixels).toEqual([390, 844]);
    // Size on the screen and light of one parcel do not depend on the buffer.
    expect([half.size, half.light]).toEqual([full.size, full.light]);
    // One quad from four corners, not two triangles from six.
    expect(half.vertices).toBe(4);
  });

  it('more parcels than the full count keep the full point', async () => {
    const drawn = await card();
    expect(drawn(200_000).size).toBeCloseTo(drawn(100_000).size, 6);
  });
});
