/// <reference types="@webgpu/types" />
// Used by gasDrag.law.test.ts: runs the shared drag law on the GPU through TypeGPU, writing into a
// plain GPUBuffer that the raw WebGPU code then reads.
import { d, tgpu } from 'typegpu';
import { dragShareWgsl } from '../src/physics/laws.ts';

export async function drag(cases: number[][]) {
  const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
  const root = tgpu.initFromDevice({ device });
  const n = cases.length;
  const raw = device.createBuffer({ size: 4 * n, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const out = root.createBuffer(d.arrayOf(d.f32, n), raw).$usage('storage').as('mutable');
  const inputs = root.createBuffer(d.arrayOf(d.f32, 5 * n), cases.flat()).$usage('storage').as('readonly');
  const kernel = tgpu.computeFn({ workgroupSize: [1], in: { id: d.builtin.globalInvocationId } })(({ id }) => {
    'use gpu';
    const k = id.x * 5;
    out.$[id.x] = dragShareWgsl(inputs.$[k]!, inputs.$[k + 1]!, inputs.$[k + 2]!, inputs.$[k + 3]!, inputs.$[k + 4]!);
  });
  device.pushErrorScope('validation');
  root.createComputePipeline({ compute: kernel }).dispatchWorkgroups(n);
  const staging = device.createBuffer({ size: 4 * n, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(raw, 0, staging, 0, 4 * n);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const gpu = Array.from(new Float32Array(staging.getMappedRange()));
  const error = (await device.popErrorScope())?.message;
  const sameBuffer = root.unwrap(out.buffer) === raw;
  device.destroy();
  return { error, sameBuffer, gpu };
}
