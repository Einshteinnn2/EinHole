/**
 * @law Gravitational lensing keeps surface brightness: a ray bent on its way shows the sky it
 *      comes from at the same brightness as a straight one. The hole paints no dark ring.
 * Source: https://doi.org/10.1016/S0370-1573(00)00082-X (Bartelmann & Schneider 2001)
 */
import { describe, expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { GEODESIC_RAYMARCH_FRAG } from './shaders/geodesicRaymarch.glsl.ts';
import { SKY_GLSL } from './shaders/sky.glsl.ts';

const WIDTH = 512;
const DISTANCE = 32; // rs; the shadow edge is then at 4.6 degrees
const TAN_HALF = Math.tan((12 * Math.PI) / 180);
const TEXEL = 0.5;
// sampleSky's camera curve on an even sky, red channel: stars, then the galaxy's glow.
const UNDARKENED = TEXEL * (0.35 + 2.5 * TEXEL) + TEXEL * TEXEL * 0.25;

describe('the sky behind a black hole', () => {
  it('is as bright in the ring from 4.7 to 10 degrees as where nothing bends it', async () => {
    const lookup = 'vec4 sky = skyTexel(dir);';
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

describe('the galaxy behind the holes', () => {
  // The bend is seen only on something behind the hole. The cameras of the hole scenes look down
  // at the origin (scenes/presets.ts), and the Milky Way centre has to lie behind that view.
  it.each([[0, 16, 66], [0, 18, 44]])('lies behind the view from (%d, %d, %d)', (x, y, z) => {
    const centre = /centre = vec3\(([^)]+)\)/.exec(SKY_GLSL)![1].split(',').map(Number);
    const view = [x, y, z].map((v) => -v / Math.hypot(x, y, z));
    const cosine = centre.reduce((sum, v, i) => sum + v * view[i], 0);
    expect((Math.acos(Math.min(1, cosine)) * 180) / Math.PI).toBeLessThan(12);
  });
});

describe('the sharpness of the sky', () => {
  // Stripes of latitude as fine as the star map (4096 x 2048), seen with two pixels to a texel.
  // A copy into a coarser cube, or a coarser mip level, turns them into even grey. At 80 degrees
  // of declination a pixel spans about six times more texels of longitude than of latitude.
  it.each([
    ['near the first view', [1, 0, 0, 0, 1, 0, 0, 0, 1], false],
    ['at declination 80 degrees', [-0.70038, -0.42383, -0.57431, 0.22318, -0.89431, 0.38781, -0.67798, 0.14343, 0.72095], true],
  ] as const)('keeps the finest detail of the star map %s', async (_, basis, stripes) => {
    const pixel = (0.5 * 2 * Math.PI) / 4096;
    const [row] = await renderRows(GEODESIC_RAYMARCH_FRAG, [{
      width: WIDTH, output: 0,
      uniforms: {
        uCamPos: { type: '3f', value: [0, 0, -DISTANCE] },
        uCamBasis: { type: 'mat3', value: [...basis] },
        // A one-row picture with square pixels.
        uTanHalfFov: { type: '1f', value: [pixel / 2] },
        uAspect: { type: '1f', value: [WIDTH] },
        uResolution: { type: '2f', value: [WIDTH, 1] },
        uBhCount: { type: '1i', value: [0] },
        uStarBrightness: { type: '1f', value: [1] },
      },
    }], { width: 4096, height: 2048, stripes });
    const red = row.filter((_, i) => i % 4 === 0);
    console.log('checker on screen:', Math.min(...red).toFixed(3), 'to', Math.max(...red).toFixed(3));
    expect(Math.max(...red)).toBeGreaterThan(0.1);
    expect(Math.min(...red)).toBeLessThan(0.05 * Math.max(...red));
  }, 120_000);
});
