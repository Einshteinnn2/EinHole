/**
 * @law Shadow of a non-spinning hole: a static observer at distance d sees it with
 *      angular radius α, sin α = (3√3/2) (rs/d) √(1 − rs/d).
 * Source: https://doi.org/10.1093/mnras/131.3.463 (Synge 1966)
 */
import { describe, expect, it } from 'vitest';
import { renderRows, type Uniforms } from './glsl.fixture.ts';
import { GEODESIC_RAYMARCH_FRAG } from './shaders/geodesicRaymarch.glsl.ts';

const WIDTH = 2048;
const DISTANCES = [4, 10, 30]; // in rs

const reference = (d: number) => Math.asin(1.5 * Math.sqrt(3) * (1 / d) * Math.sqrt(1 - 1 / d));
// The predicted edge sits three quarters of the way to the right side of the row.
const tanHalfFov = (d: number) => Math.tan(reference(d)) / 0.75;

function uniforms(d: number, holes: 1 | 2): Uniforms {
  return {
    uCamPos: { type: '3f', value: [0, 0, -d] },
    uCamBasis: { type: 'mat3', value: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    uTanHalfFov: { type: '1f', value: [tanHalfFov(d)] },
    uAspect: { type: '1f', value: [1] },
    uResolution: { type: '2f', value: [WIDTH, 1] },
    uBhCount: { type: '1i', value: [holes] },
    // The second hole is tiny and behind the camera: it only selects the many-hole path.
    'uBhPosRs[0]': { type: '4f', value: [0, 0, 0, 1, 0, 0, -5000, 1e-6] },
  };
}

/** Angle of the first ray right of centre that the shader does not mark as captured. */
const edge = (row: number[], d: number) => {
  let x = WIDTH / 2;
  while (x < WIDTH && row[4 * x + 1] > 0.5) x++;
  return Math.atan(((2 * x) / WIDTH - 1) * tanHalfFov(d));
};

describe('black hole shadow', () => {
  it('has the Synge radius; the many-hole shortcut is larger by the recorded amount', async () => {
    const rows = await renderRows(GEODESIC_RAYMARCH_FRAG, [1, 2].flatMap((holes) =>
      DISTANCES.map((d) => ({ uniforms: uniforms(d, holes as 1 | 2), width: WIDTH, output: 1 }))));
    const ratios = rows.map((row, i) => edge(row, DISTANCES[i % 3]) / reference(DISTANCES[i % 3]));
    console.log('shadow radius / Synge at', DISTANCES, 'rs: one hole', ratios.slice(0, 3), 'two holes', ratios.slice(3));
    // 0.3%: two pixels of 1365 across the radius.
    for (const ratio of ratios.slice(0, 3)) expect(Math.abs(ratio - 1)).toBeLessThan(0.003);
    // Known simplification, not the law: with several holes the ray speed is reset
    // each step, so the shadow grows by 11% at 4 rs, 5% at 10 rs and 2% at 30 rs.
    [1.115, 1.052, 1.017].forEach((known, i) => expect(Math.abs(ratios[i + 3] - known)).toBeLessThan(0.005));
  }, 120_000);
});
