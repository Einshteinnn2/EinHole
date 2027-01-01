/**
 * @law Doppler factor of moving gas: δ = √(1 − β²) / (1 − β·n); the disk is brighter and hotter where
 *      it comes towards the camera and dimmer where it recedes.
 * Source: https://arxiv.org/abs/1502.03808 (James, von Tunzelmann, Franklin & Thorne 2015)
 */
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { SEEN_SHIFT } from './gas/gas.wgsl.ts';

type Case = [beta: number, cos: number, strength: number];

/** Run the shader's own function on a software WebGPU adapter. */
async function onGpu(cases: Case[]): Promise<number[]> {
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
    return await page.evaluate(async ({ code, cases }) => {
      const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
      const shader = device.createShaderModule({ code: `${code}
@group(0) @binding(0) var<storage, read> input: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> output: array<f32>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = input[id.x];
  let sine = sqrt(max(0.0, 1.0 - c.y * c.y));
  output[id.x] = seenShift(vec3f(c.x * c.y, c.x * sine, 0.0), vec3f(1.0, 0.0, 0.0), c.z);
}` });
      const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: shader } });
      const input = new Float32Array(cases.flatMap((c) => [...c, 0]));
      const buffer = (size: number, usage: number) => device.createBuffer({ size, usage });
      const from = buffer(input.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      const to = buffer(cases.length * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
      const read = buffer(cases.length * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      device.queue.writeBuffer(from, 0, input);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: from } }, { binding: 1, resource: { buffer: to } }] }));
      pass.dispatchWorkgroups(cases.length);
      pass.end();
      encoder.copyBufferToBuffer(to, 0, read, 0, cases.length * 4);
      device.queue.submit([encoder.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      return Array.from(new Float32Array(read.getMappedRange()));
    }, { code: SEEN_SHIFT, cases });
  } finally {
    await browser.close();
  }
}

describe('GPU gas Doppler shift', () => {
  it('follows δ between the limits of the picture, and is off at strength zero', async () => {
    const cases: Case[] = [[0.1, 1, 1], [0.1, -1, 1], [0.2, 0, 1], [0.2, 0.5, 1], [0.6, 1, 1], [0.6, -1, 1], [0.6, 1, 0]];
    const got = await onGpu(cases);
    cases.forEach(([beta, cos, strength], i) => {
      const delta = Math.sqrt(1 - beta * beta) / (1 - beta * cos);
      const want = Math.min(1.25, Math.max(0.6, 1 + (delta - 1) * strength));
      expect(got[i]).toBeCloseTo(want, 3);
    });
    expect(got[0]).toBeGreaterThan(1);
    expect(got[1]).toBeLessThan(1);
    expect(got[6]).toBe(1);
  }, 120_000);
});
