/**
 * @law A circular orbit in the Paczyński–Wiita potential Φ = −GM/(r − rs) has speed √(GM·r)/(r − rs).
 *      Gas that the feed returns to a disk starts on such an orbit.
 * Source: https://arxiv.org/abs/0904.0913 (Abramowicz 2009, the Paczyński–Wiita potential)
 * @law A companion cuts a hole's disk at R = a · R_Egg(q)/a · 0.733 μ^0.07 (circle; μ = lighter mass / total).
 * Source: https://doi.org/10.1111/j.1365-2966.2005.08905.x (Pichardo, Sparke & Aguilar 2005, eq. 6)
 */
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { FALLEN_INTS } from './gas/fallen.ts';
import { CELLS, MOVE, PARAMS_BYTES } from './gas/gas.wgsl.ts';

const GM = 16, RS = 1.28, OUTER = 8, N = 64;

/** One gas step of the real shader, every parcel swallowed by a second hole at x = 100. */
async function swallow(feed: number, rs = RS, far = 100, gone = false): Promise<number[]> {
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
      '--use-webgpu-adapter=swiftshader'],
  });
  try {
    const page = await browser.newPage();
    // WebGPU needs a secure page; this one is served from memory.
    await page.route('http://localhost/law', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
    await page.goto('http://localhost/law');
    return await page.evaluate(async ({ code, bytes, cells, fallenBytes, feed, GM, RS, OUTER, N, far, gone }) => {
      const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
      const buffer = (size: number, usage: number) => device.createBuffer({ size, usage });
      const params = new ArrayBuffer(bytes);
      const f = new Float32Array(params), u = new Uint32Array(params);
      f.set([0, 0, 0, GM], 0);
      f.set([0, 0, 0, RS], 20);
      f.set([far, 0, 0, GM], 4);
      f.set([0, 0, 0, RS], 16);
      f[32] = 0.01;
      u.set([1, 2, N], 33);
      f.set([0, 1, 0, OUTER], 40);
      f.set([0, 1, 0, OUTER], 44);
      f[56] = feed;
      const parcels = new Float32Array(8 * N);
      for (let i = 0; i < N; i++) parcels.set([far + RS, 0, 0, gone ? 0 : 1], 8 * i);
      const uniform = buffer(bytes, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
      const potential = buffer(cells * 4, GPUBufferUsage.STORAGE);
      const store = buffer(parcels.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
      // The donor's budget for gas that was already gone: parcels that die in this step need none.
      const due = buffer(4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      if (gone) device.queue.writeBuffer(due, 0, new Int32Array([N]));
      // Where the shader counts the mass that falls in (gas/gasFall.law.test.ts).
      const fallen = buffer(fallenBytes, GPUBufferUsage.STORAGE);
      const read = buffer(parcels.byteLength, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      device.queue.writeBuffer(uniform, 0, params);
      device.queue.writeBuffer(store, 0, parcels);
      const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }) } });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
        entries: [potential, store, uniform, due, fallen].map((b, binding) => ({ binding, resource: { buffer: b } })) }));
      pass.dispatchWorkgroups(1);
      pass.end();
      encoder.copyBufferToBuffer(store, 0, read, 0, parcels.byteLength);
      device.queue.submit([encoder.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      return Array.from(new Float32Array(read.getMappedRange()));
    }, { code: MOVE, bytes: PARAMS_BYTES, cells: CELLS, fallenBytes: FALLEN_INTS * 4, feed, GM, RS: rs, OUTER, N, far, gone });
  } finally {
    await browser.close();
  }
}

describe('GPU gas disk feed', () => {
  it('is off: swallowed parcels die', async () => {
    const out = await swallow(0);
    for (let i = 0; i < N; i++) {
      expect(out[8 * i + 3]).toBe(0);
      // A step that did not run reads back as zeros: the dead parcel is still at the hole.
      expect(out[8 * i]).toBeCloseTo(100 + RS, 0);
    }
  }, 120_000);

  // 0.19 is a light hole at low G: the annulus is sized as for 0.5, the orbit is not.
  it.each([RS, 0.19])('is on, rs %f: parcels return on circular orbits round the hole that took them', async (rs) => {
    const out = await swallow(1, rs);
    const size = Math.max(rs, 0.5);
    const angles: number[] = [];
    for (let i = 0; i < N; i++) {
      const [px, y, z, alive, vx, vy, vz] = out.slice(8 * i, 8 * i + 7);
      const x = px - 100;
      const r = Math.hypot(x, z);
      expect(alive).toBe(2); // a new parcel in this place: HEAT forgets its history
      expect(r).toBeGreaterThan(size * Math.max(OUTER * 0.72, 6) - 0.01);
      expect(r).toBeLessThan(size * Math.max(OUTER * 1.15, 12) + 0.01);
      expect(Math.abs(y)).toBeLessThan(size * 0.3);
      // WGSL sin and cos are good to 2^-11, so the measured radius is too.
      expect(Math.hypot(vx, vy, vz)).toBeCloseTo(Math.sqrt(GM * r) / (r - rs), 2);
      expect((x * vx + z * vz) / r).toBeCloseTo(0, 3);
      // Prograde about the disk axis (+y).
      expect(z * vx - x * vz).toBeGreaterThan(0);
      angles.push(Math.atan2(z, x));
    }
    expect(new Set(angles.map((a) => Math.floor((a + Math.PI) / (Math.PI / 2)))).size).toBe(4);
  }, 120_000);

  it('gas that was gone comes back as a new parcel', async () => {
    const out = await swallow(1, RS, 100, true);
    for (let i = 0; i < N; i++) expect(out[8 * i + 3]).toBe(2);
  }, 120_000);

  it('with a companion near: parcels return inside the tidal truncation radius', async () => {
    const a = 20, out = await swallow(1, RS, a);
    // Equal masses: Eggleton 1983 gives 0.3789 a for the Roche lobe, μ is 1/2.
    const limit = a * 0.3789 * 0.733 * 0.5 ** 0.07;
    for (let i = 0; i < N; i++) {
      const [px, , z, alive] = out.slice(8 * i, 8 * i + 4);
      expect(alive).toBe(2); // a new parcel in this place: HEAT forgets its history
      expect(Math.hypot(px - a, z)).toBeLessThan(limit + 0.01);
    }
  }, 120_000);

  it('with a companion too near for a disk: parcels stay gone', async () => {
    const a = 8, out = await swallow(1, RS, a);
    for (let i = 0; i < N; i++) {
      expect(out[8 * i + 3]).toBe(0);
      // A step that did not run reads back as zeros.
      expect(out[8 * i]).not.toBe(0);
    }
  }, 120_000);
});
