/**
 * @law Gravitational lensing keeps surface brightness: a ray bent on its way shows the sky it
 *      comes from at the same brightness as a straight one. The hole paints no dark ring.
 * Source: https://doi.org/10.1016/S0370-1573(00)00082-X (Bartelmann & Schneider 2001)
 */
import { describe, expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { GEODESIC_RAYMARCH_FRAG } from './shaders/geodesicRaymarch.glsl.ts';

const WIDTH = 512;
const DISTANCE = 32; // rs; the shadow edge is then at 4.6 degrees
const TAN_HALF = Math.tan((12 * Math.PI) / 180);
const TEXEL = 0.5;
// sampleSky's camera curve on an even sky, red channel: stars, then the galaxy's glow.
const UNDARKENED = TEXEL * (0.35 + 2.5 * TEXEL) + TEXEL * TEXEL * 0.25;

describe('the sky behind a black hole', () => {
  it('is as bright in the ring from 4.7 to 10 degrees as where nothing bends it', async () => {
    const lookup = 'vec4 sky = texture(uSky, dir);';
    expect(GEODESIC_RAYMARCH_FRAG).toContain(lookup);
    const even = GEODESIC_RAYMARCH_FRAG.replace(lookup, `vec4 sky = vec4(${TEXEL});`);
    const [row] = await renderRows(even, [{
      width: WIDTH, output: 0,
      uniforms: {
        uCamPos: { type: '3f', value: [0, 0, -DISTANCE] },
        uCamBasis: { type: 'mat3', value: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        uTanHalfFov: { type: '1f', value: [TAN_HALF] },
        uAspect: { type: '1f', value: [1] },
        uResolution: { type: '2f', value: [WIDTH, 1] },
        uBhCount: { type: '1i', value: [1] },
        'uBhPosRs[0]': { type: '4f', value: [0, 0, 0, 1] },
        uStarBrightness: { type: '1f', value: [1] },
        uNebulaBrightness: { type: '1f', value: [1] },
      },
    }]);
    const ring = Array.from({ length: WIDTH }, (_, x) => x).filter((x) => {
      const angle = Math.abs((Math.atan(((2 * x + 1) / WIDTH - 1) * TAN_HALF) * 180) / Math.PI);
      return angle > 4.7 && angle < 10;
    });
    expect(ring.length).toBeGreaterThan(100);
    const ratios = ring.map((x) => row[4 * x] / UNDARKENED);
    console.log('sky in the ring / undarkened:', Math.min(...ratios).toFixed(3), 'to', Math.max(...ratios).toFixed(3));
    for (const ratio of ratios) expect(ratio).toBeCloseTo(1, 3);
  }, 120_000);
});
