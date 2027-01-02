/**
 * Laws that the engine (CPU) and the WebGPU gas share: each is written here once. The 'use gpu'
 * mark lets unplugin-typegpu turn the same body into WGSL. The plugin also turns its operators into
 * tsover-runtime calls on the CPU.
 */
import { d, tgpu } from 'typegpu';

// The operator helpers live with the vector schemas, and a production build drops them when no
// vector is made (https://github.com/software-mansion/TypeGPU/issues/3602, TypeGPU 0.12.12).
void d.vec3f(1);

/**
 * α-viscosity: the share of its tangential velocity that a parcel at radius r loses in the time h.
 * Source: Pringle 1981 (gas/gasDrag.law.test.ts). The 0.02 cap is our numerical choice.
 */
export function dragShare(alpha: number, aspect: number, speed: number, h: number, r: number): number {
  'use gpu';
  return Math.min(0.02, (0.75 * alpha * (aspect * aspect) * speed * h) / r);
}

/** The same function with its WGSL types: tgpu.resolve gives its shader source. */
export const dragShareWgsl = tgpu.fn([d.f32, d.f32, d.f32, d.f32, d.f32], d.f32)(dragShare);
