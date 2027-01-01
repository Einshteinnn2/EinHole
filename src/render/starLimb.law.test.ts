/**
 * @law Light comes from matter. Beside its photosphere a star shows nothing: the corona is far
 *      too faint to be seen outside an eclipse. A pixel the silhouette crosses is covered in part.
 * Source: https://doi.org/10.1093/mnras/81.5.361 (Milne 1921, the limb); corona:
 *         https://scied.ucar.edu/solar-corona
 */
import { describe, expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { cut } from './shader.fixture.ts';
import { GEODESIC_RAYMARCH_FRAG } from './shaders/geodesicRaymarch.glsl.ts';

const D = 15, WIDTH = 1024, TAN = 6 / D;

/** One row through the middle of a star of radius 1 seen from D, stretched along the row. */
async function row(shift: number, stretch: number) {
  const [pixels] = await renderRows(GEODESIC_RAYMARCH_FRAG.replace(/^#version.*\n/, ''), [{
    width: WIDTH, output: 0,
    uniforms: {
      uCamPos: { type: '3f', value: [0, 0, -D] },
      uCamBasis: { type: 'mat3', value: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      uTanHalfFov: { type: '1f', value: [TAN] },
      uAspect: { type: '1f', value: [1] },
      uResolution: { type: '2f', value: [WIDTH, WIDTH] },
      uBhCount: { type: '1i', value: [1] },
      // A hole too small to bend anything, far off the row: the star is traced only beside one.
      'uBhPosRs[0]': { type: '4f', value: [0, 40, 0, 0.001] },
      'uBhDiskNormalSpin[0]': { type: '4f', value: [0, 1, 0, 1] },
      // The shift is in pixels along the row.
      uStarPosRadius: { type: '4f', value: [shift * TAN * D * 2 / WIDTH, 0, 0, 1] },
      uStarAxisStretch: { type: '4f', value: [1, 0, 0, stretch] },
      uStarVelocityTemp: { type: '4f', value: [0, 0, 0, 5800] },
    },
  }]);
  return Array.from({ length: WIDTH }, (_, i) => pixels[4 * i] + pixels[4 * i + 1] + pixels[4 * i + 2]);
}

/** Pixels from the silhouette of the spheroid, outward positive. */
const beyond = (i: number, stretch: number) =>
  Math.abs(i + 0.5 - WIDTH / 2) - stretch / Math.sqrt(D * D - 1 / stretch) / TAN * WIDTH / 2;

describe('the traced star', () => {
  it('lights its disc and nothing beyond its edge, also at a stretched tip', async () => {
    for (const stretch of [1, 2]) {
      const light = await row(0, stretch);
      expect(light[WIDTH / 2]).toBeGreaterThan(0.5);
      expect(Math.max(...light.filter((_, i) => beyond(i, stretch) > 1.5))).toBeLessThan(1e-3);
    }
  }, 120_000);

  it('covers the edge pixel by the part the silhouette takes of it', async () => {
    // The pixel that starts 0.976 pixels outside: shift the star so it is 0.75 and then 0.25 out.
    const pixel = 598;
    const out = beyond(pixel, 1);
    const far = (await row(out - 0.75, 1))[pixel], near = (await row(out - 0.25, 1))[pixel];
    expect(far).toBeGreaterThan(0);
    expect(near / far).toBeGreaterThan(2);
    expect(near / far).toBeLessThan(4);
  }, 120_000);
});

/** Run one law of the shader on a row of inputs. */
async function law(name: string, call: string, width: number) {
  const source = cut(`float ${name}(`, '\n}');
  const probe = `precision highp float;\n${source}}\nin vec2 vUv;\nout vec4 outColor;\nvoid main() { float x = vUv.x; outColor = vec4(${call}); }`;
  const [row] = await renderRows(probe, [{ width, output: 0, uniforms: {} }]);
  return Array.from({ length: width }, (_, i) => ({ x: (i + 0.5) / width, y: row[4 * i] }));
}

describe('what shades a star', () => {
  // Source: https://doi.org/10.1093/mnras/81.5.361 (Milne 1921): a grey atmosphere, I(mu) ~ 2 + 3 mu.
  it('darkens the limb as a grey atmosphere does', async () => {
    for (const { x, y } of await law('limbDarkening', 'limbDarkening(x)', 16)) {
      expect(y).toBeCloseTo((2 + 3 * x) / 5, 5);
    }
  }, 120_000);

  // Source: https://doi.org/10.1093/mnras/84.9.665 (von Zeipel 1924): T ~ g^(1/4) in a radiative
  // envelope; https://doi.org/10.1051/0004-6361/201117252 gives Lucy's g^0.08 for a convective one.
  it('cools the stretched tips and heats the sides of a tidally distorted star', async () => {
    const stretch = 1.5, tide = 1 - 1 / stretch;
    for (const [kelvin, beta] of [[9000, 0.25], [5600, 0.08]]) {
      for (const { x, y } of await law('gravityDarkening', `gravityDarkening(x, ${stretch.toFixed(1)}, ${kelvin}.0)`, 16)) {
        // Surface gravity of a Roche equipotential to first order in the tide.
        const gravity = 1 - 2 * tide * (1.5 * x * x - 0.5);
        expect(y).toBeCloseTo(gravity ** beta, 4);
      }
    }
    const [round] = await law('gravityDarkening', 'gravityDarkening(1.0, 1.0, 9000.0)', 1);
    expect(round.y).toBe(1);
  }, 120_000);
});
