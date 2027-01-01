/**
 * @law A Lambert surface shows max(cos i, 0) of the light that falls on it, from any direction.
 *      A sphere of it then has a geometric albedo of 2/3 and the phase curve
 *      (sin a + (pi - a) cos a) / pi, a = angle between the light and the viewer.
 * Source: https://arxiv.org/abs/2103.02673 (Heng, Morris & Kitzmann 2021, eq. 11 and fig. 2)
 */
import { describe, expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { BODY_FRAG } from './shaders/particles.glsl.ts';

const start = BODY_FRAG.indexOf('float lambert(');
const lambert = BODY_FRAG.slice(start, BODY_FRAG.indexOf('\n}', start) + 2);
const N = 90;
/** The shader's own light law, summed over the disk a sphere shows to a distant viewer. */
const probe = `precision highp float;
uniform float uPhase;
out vec4 outColor;
${lambert}
void main() {
  int i = int(gl_FragCoord.x);
  vec2 p = (vec2(i % ${N}, i / ${N}) + 0.5) / ${N}.0 * 2.0 - 1.0;
  float r2 = dot(p, p);
  vec3 n = vec3(p, sqrt(max(1.0 - r2, 0.0)));
  vec3 light = vec3(sin(uPhase), 0.0, cos(uPhase));
  outColor = vec4(r2 < 1.0 ? lambert(n, light) : 0.0, r2 < 1.0 ? 1.0 : 0.0, 0.0, 1.0);
}`;

describe('planet in reflected light', () => {
  it('follows the Lambert sphere phase curve from full to nearly new', async () => {
    expect(start).toBeGreaterThan(0);
    const degrees = [0, 30, 60, 90, 120, 150];
    const rows = await renderRows(probe, degrees.map((d) => ({
      width: N * N, output: 0, uniforms: { uPhase: { type: '1f' as const, value: [d * Math.PI / 180] } },
    })));
    degrees.forEach((d, k) => {
      let light = 0, area = 0;
      for (let i = 0; i < rows[k].length; i += 4) { light += rows[k][i]; area += rows[k][i + 1]; }
      const a = d * Math.PI / 180;
      const expected = (2 / 3) * (Math.sin(a) + (Math.PI - a) * Math.cos(a)) / Math.PI;
      console.log('phase', d, 'mean brightness', (light / area).toFixed(4), 'law', expected.toFixed(4));
      expect(Math.abs(light / area - expected)).toBeLessThan(0.005);
    });
  }, 120_000);
});
