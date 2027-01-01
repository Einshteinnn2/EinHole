/**
 * @law Gas that glows also absorbs: along a ray I = S (1 - exp(-tau)). Stacked debris parcels
 *      never outshine their source function, and their optical depth follows mass, not sprite size.
 * Source: https://doi.org/10.1002/9783527618170 (Rybicki & Lightman 1979, sec. 1.4)
 */
import { describe, expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { PARTICLES_FRAG, PARTICLES_VERT } from './shaders/particles.glsl.ts';

/** The shader's own text between two markers, so the real formula is tested. */
function cut(source: string, from: string, to: string) {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`shader no longer has: ${from}`);
  return source.slice(a, source.indexOf('\n', b) + 1);
}
const one = (name: string, value: number) => ({ [name]: { type: '1f' as const, value: [value] } });

describe('tidal debris light', () => {
  it('composes to S (1 - exp(-tau)) however many parcels are stacked', async () => {
    // The whole particle shader, with its varyings fed in and the sprite sampled at its centre.
    const probe = PARTICLES_FRAG.replace(/^(flat )?in /gm, 'uniform ').replace(/gl_PointCoord/g, 'vec2(0.5)');
    const source = Number(/DEBRIS_SOURCE = ([\d.]+)/.exec(PARTICLES_FRAG)![1]);
    const parcel = 0.17, counts = [1, 5, 40, 2400];
    const [[r, g, b, a]] = await renderRows(probe, [{
      width: 1, output: 0,
      uniforms: {
        ...one('vAlive', 1), ...one('vTidal', 1), ...one('vDepth', parcel), ...one('vTemp', 10000),
        ...one('vShift', 1), ...one('uOpacity', 1), ...one('uDebrisLife', 20),
        vStreak: { type: '2f' as const, value: [1, 0] },
        uResolution: { type: '2f' as const, value: [1, 1] },
      },
    }]);
    expect(Math.abs(a - (1 - Math.exp(-parcel)))).toBeLessThan(1e-4); // it absorbs what it covers
    for (const channel of [r, g, b]) {
      let light = 0;
      for (const n of counts) {
        light = 0;
        for (let i = 0; i < n; i++) light = channel + light * (1 - a); // the renderer's premultiplied blend
        expect(light).toBeLessThanOrEqual(source * 1.0001);
        expect(Math.abs(light - (channel / a) * (1 - Math.exp(-n * parcel)))).toBeLessThan(1e-3);
      }
    }
  }, 120_000);

  it('spreads kappa times mass over the footprint, whatever the sprite size and stretch', async () => {
    const n = 64;
    const probe = `precision highp float;
uniform float uMass, uPx, uSize, uStretch;
out vec4 outColor;
${cut(PARTICLES_VERT, 'const float DEBRIS_OPACITY', 'return DEBRIS_OPACITY * mass')}}
void main() {
  int i = int(gl_FragCoord.x);
  vec2 d = (vec2(i % ${n}, i / ${n}) + 0.5) / ${n}.0 - 0.5;
  float r2 = dot(d, d), stretch = uStretch;
  vec2 along = vec2(1.0, 0.0), q = d;
  float u = dot(q, along);
  float v = dot(q, vec2(-along.y, along.x)) * stretch;
${cut(PARTICLES_FRAG, 'float e2 = u * u + v * v;', 'float fade =')}
${cut(PARTICLES_FRAG, 'float tau = vDepth', 'float tau = vDepth').replace(/vDepth/, 'parcelDepth(uMass, uPx, uSize, uStretch)').replace('* uOpacity * (1.0 - smoothstep(0.7, 1.0, vAge / uDebrisLife))', '')}
  outColor = vec4(r2 > 0.25 ? 0.0 : tau);
}`;
    const mass = 1.2e-4, px = 16, sprites = [[8, 1], [24, 1], [64, 1], [64, 2], [64, 5]];
    const rows = await renderRows(probe, sprites.map(([size, stretch]) => ({
      width: n * n, output: 0,
      uniforms: { ...one('uMass', mass), ...one('uPx', px), ...one('uSize', size), ...one('uStretch', stretch) },
    })));
    const kappa = Number(/DEBRIS_OPACITY = ([\d.]+)/.exec(PARTICLES_VERT)![1]);
    sprites.forEach(([size, stretch], k) => {
      let sum = 0;
      for (let i = 0; i < n * n; i++) sum += rows[k][4 * i];
      const total = (sum / (n * n)) * size * size; // optical depth times pixels
      console.log('debris parcel', size, 'px, stretch', stretch, ': kappa m recovered', (total / (px * px * mass * kappa)).toFixed(3));
      expect(Math.abs(total / (px * px * mass * kappa) - 1)).toBeLessThan(0.1);
    });
  }, 120_000);
});
