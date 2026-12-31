/**
 * @law Shadow of a non-spinning hole: a static observer at distance d sees it with
 *      angular radius α, sin α = (3√3/2) (rs/d) √(1 − rs/d), and a ray passing outside it
 *      turns by the Schwarzschild orbit integral φ = ∫ du / √(1/b² − u² + rs·u³).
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

/** Angle swept by a ray from radius d, past its closest point, to infinity; rs = 1. */
function turn(b: number, d: number) {
  const g = (u: number) => 1 / b ** 2 - u * u + u ** 3;
  let lo = 0, hi = 2 / 3; // g falls from 1/b² to below zero on this range when b > 3√3/2
  for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (g(mid) > 0) lo = mid; else hi = mid; }
  const top = lo;
  // u = top − t² removes the integrable singularity at the closest point.
  const integral = (from: number) => {
    const end = Math.sqrt(top - from), n = 4000, h = end / n;
    let sum = 0;
    for (let k = 0; k < n; k++) { const t = (k + 0.5) * h; sum += (2 * t * h) / Math.sqrt(g(top - t * t)); }
    return sum;
  };
  return integral(1 / d) + integral(0);
}

describe('black hole shadow', () => {
  it('has the Synge radius; the many-hole shortcut is larger by the recorded amount', async () => {
    const rows = await renderRows(GEODESIC_RAYMARCH_FRAG, [1, 2].flatMap((holes) =>
      DISTANCES.map((d) => ({ uniforms: uniforms(d, holes as 1 | 2), width: WIDTH, output: 1 }))));
    const ratios = rows.map((row, i) => edge(row, DISTANCES[i % 3]) / reference(DISTANCES[i % 3]));
    console.log('shadow radius / Synge at', DISTANCES, 'rs: one hole', ratios.slice(0, 3), 'two holes', ratios.slice(3));
    // 0.15%: the radius is 768 pixels, so one pixel is 0.13%.
    for (const ratio of ratios.slice(0, 3)) expect(Math.abs(ratio - 1)).toBeLessThan(0.0015);
    // Known simplification, not the law: with several holes the ray speed is reset
    // each step, so the shadow grows by 11% at 4 rs, 5% at 10 rs and 2% at 30 rs.
    [1.115, 1.052, 1.017].forEach((known, i) => expect(Math.abs(ratios[i + 3] - known)).toBeLessThan(0.005));
  }, 120_000);

  // With one hole the edge above is a closed-form test in the shader. This one checks the ray integrator.
  it('bends the light that escapes by the exact angle', async () => {
    const d = 15, impacts = [3, 4, 6, 10]; // all in rs
    // Replace only the final colour, so the shader reports where the marched ray ends up.
    const tail = 'outColor = vec4(max(accumLight, vec3(0.0)), 1.0);';
    expect(GEODESIC_RAYMARCH_FRAG).toContain(tail);
    const probe = GEODESIC_RAYMARCH_FRAG.replace(tail, 'outColor = vec4(normalize(vel), escaped ? 1.0 : 0.0);');
    const rows = await renderRows(probe, impacts.map((b) => {
      const angle = Math.asin((b / d) * Math.sqrt(1 - 1 / d)); // from the line to the hole
      return {
        width: 1, output: 0,
        uniforms: {
          ...uniforms(d, 1),
          uTanHalfFov: { type: '1f' as const, value: [0] },
          uCamBasis: { type: 'mat3' as const, value: [1, 0, 0, 0, 1, 0, Math.sin(angle), 0, Math.cos(angle)] },
        },
      };
    }));
    impacts.forEach((b, i) => {
      const [x, , z, escaped] = rows[i];
      expect(escaped).toBe(1);
      // Camera at angle π (on the −z side); the position angle falls by φ on the way to infinity.
      const end = Math.PI - turn(b, d);
      const error = Math.atan2(x, z) - end;
      const wrapped = Math.atan2(Math.sin(error), Math.cos(error));
      console.log('impact', b, 'rs: swept', turn(b, d).toFixed(3), 'rad, engine error', wrapped.toExponential(2));
      expect(Math.abs(wrapped)).toBeLessThan(1e-3); // measured 4e-4 at most: finite steps and exit at 30 rs
    });
  }, 120_000);
});
