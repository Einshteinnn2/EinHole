/**
 * @law Gravity bends the light of gas near a hole: the image of matter at radius r, at angle psi
 *      from the line to a distant viewer, appears at the impact parameter of the null geodesic
 *      that joins them. So the far side of a disk rises over the shadow.
 * Source: https://doi.org/10.1051/0004-6361/202037471 (Poutanen 2020, A&A 640 A24)
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { expect, test } from 'vitest';
import { DRAW } from './gas.wgsl.ts';

/** Impact parameter in rs of the image, by direct integration of d2u/dphi2 = -u + 1.5 u^2
 *  (rs = 1) from the viewer and a root search on b; not from any formula the shader uses. */
const GEODESIC: [r: number, psiDegrees: number, impact: number][] = [
  [3, 90, 3.466], [3, 150, 3.520], [3, 165, 3.382],
  [6, 60, 5.339], [6, 90, 6.481], [6, 120, 6.357], [6, 150, 5.364], [6, 165, 4.775],
  [10, 90, 10.488], [10, 165, 6.339], [30, 165, 12.774],
];
/** Near and at alignment, where the formula fails and the point lens takes over. The point lens
 *  is first order in rs / b and is up to 8 % short here, so the bound is 9 %. */
const ALIGNED: typeof GEODESIC = [[100, 178, 16.634], [100, 180, 14.891], [40, 180, 9.700]];
/** A viewer at a finite distance, 47 rs from the hole: angle on the sky, radians. */
const NEAR = 47;
const ANGLES: [r: number, psiDegrees: number, angle: number][] = [
  [6, 90, 0.138624], [6, 150, 0.107909], [10, 150, 0.145462], [20, 90, 0.418243], [20, 30, 0.323774],
];
/** Far enough that a finite viewer distance changes nothing at this tolerance. */
const VIEWER = 20_000;

const lensed = DRAW.slice(DRAW.indexOf('fn lensed('), DRAW.indexOf('\n}', DRAW.indexOf('fn lensed(')) + 2);
/** A star or a planet hides gas where it is seen, by the same law. A shadow stays put. */
const occluder = DRAW.slice(DRAW.indexOf('fn occluder('), DRAW.indexOf('\n}', DRAW.indexOf('fn occluder(')) + 2);
const probe = `
struct View { viewProj: mat4x4f, camera: vec4f, holes: array<vec4f, 4>, size: vec4f, extra: vec4f, occluders: array<vec4f, 8> }
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read_write> points: array<vec4f>;
${lensed}
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
  points[id.x] = vec4f(lensed(points[id.x].xyz), 1.0);
}`;
const occluderProbe = probe.replace('vec4f(lensed(points[id.x].xyz), 1.0)', 'vec4f(occluder(id.x), 1.0)')
  .replace(lensed, `${lensed}\n${occluder}`);

test('a parcel of the gas layer appears where the geodesic says', async () => {
  const server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls!.local[0]).href);
    // The parcels of the cases, and where the shader shows them to a viewer on the z axis.
    const show = (cases: typeof GEODESIC, viewer: number, second = [0, 0, 0, 0], code = probe, occluders: number[] = []) => page.evaluate(async ({ code, data, viewer, second, occluders }) => {
      const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
      const pipeline = await device.createComputePipelineAsync({
        layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
      });
      // View: camera (position, hole count) after the matrix, then the hole (position, rs).
      const view = new Float32Array(16 + 4 + 16 + 8 + 32);
      view.set([0, 0, viewer, second[3] ? 2 : 1], 16);
      view.set([0, 0, 0, 1], 20);
      view.set(second, 24);
      view.set(occluders, 44);
      const uniform = device.createBuffer({ size: view.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(uniform, 0, view);
      const size = data.length * 4;
      const points = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      device.queue.writeBuffer(points, 0, new Float32Array(data));
      const read = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: { buffer: points } }],
      }));
      pass.dispatchWorkgroups(data.length / 4);
      pass.end();
      encoder.copyBufferToBuffer(points, 0, read, 0, size);
      device.queue.submit([encoder.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      return Array.from(new Float32Array(read.getMappedRange()));
    }, {
      code, viewer, second, occluders,
      data: cases.flatMap(([r, psi]) => {
        const a = (psi * Math.PI) / 180;
        // At 180 degrees a hair off the axis, so that the side of the image is defined.
        return [Math.max(r * Math.sin(a), 0.001), 0, r * Math.cos(a), 0];
      }),
    }).then((images) => cases.map((_, i) => {
      const [x, y, z] = images.slice(i * 4, i * 4 + 3);
      return Math.atan(Math.hypot(x, y) / (viewer - z));
    }));
    const hold = (cases: typeof GEODESIC, measured: number[], tolerance: number) => {
      console.log(cases.map(([r, psi, law], i) => `r=${r} psi=${psi}: ${measured[i].toFixed(4)} law ${law}`).join('\n'));
      cases.forEach(([, , law], i) => expect(Math.abs(measured[i] / law - 1)).toBeLessThan(tolerance));
    };
    const impact = (angles: number[]) => angles.map((a) => Math.tan(a) * VIEWER);
    hold(GEODESIC, impact(await show(GEODESIC, VIEWER)), 0.02);
    hold(ALIGNED, impact(await show(ALIGNED, VIEWER)), 0.09);
    hold(ANGLES, await show(ANGLES, NEAR), 0.02);
    // The first occluder is the shadow of the one hole, the second a body behind that hole.
    const star = GEODESIC.find(([r, psi]) => r === 6 && psi === 165)!;
    const a = (star[1] * Math.PI) / 180;
    const seen = impact(await show([star, star], VIEWER, [0, 0, 0, 0], occluderProbe,
      [0, 0, 0, 2.6, star[0] * Math.sin(a), 0, star[0] * Math.cos(a), 1]));
    expect(seen[0]).toBeCloseTo(0, 6);
    expect(Math.abs(seen[1] / star[2] - 1)).toBeLessThan(0.02);
    // A second hole with almost no mass changes nothing, also for a parcel right behind it.
    const alone = await show(ALIGNED, VIEWER);
    const beside = await show(ALIGNED, VIEWER, [0, 0, 50, 1e-6]);
    beside.forEach((a, i) => expect(Math.abs(a / alone[i] - 1)).toBeLessThan(0.01));
  } finally {
    await browser.close();
    await server.close();
  }
}, 120_000);
