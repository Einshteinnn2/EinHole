import { GEODESIC_RAYMARCH_FRAG as SHADER } from './shaders/geodesicRaymarch.glsl.ts';

/** The shader's own text from one marker to the end of the line with the next, so the real formula is tested. */
export function cut(from: string, to: string) {
  const a = SHADER.indexOf(from), b = SHADER.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`shader no longer has: ${from}`);
  return SHADER.slice(a, SHADER.indexOf('\n', b) + 1);
}
