/**
 * @law A mass bends all light that passes it, at every distance: a ray from a camera
 *      at angle a from the mass, with impact parameter b, turns by rs (1 + cos a) / b (first order) towards it.
 *      The bend has no outer edge.
 * Source: https://doi.org/10.1086/164140 (Paczynski 1986, the point lens: 2 rs / b from infinity);
 *      the finite camera distance keeps the part of the path ahead of the camera.
 */
import { expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { GEODESIC_RAYMARCH_FRAG } from './shaders/geodesicRaymarch.glsl.ts';

const WIDTH = 512, D = 1000; // camera distance in rs
const TAN = 0.4; // impact parameters up to 370 rs

it('bends the light by rs (1 + cos a) / b far from one hole', async () => {
  const end = 'if (escaped) accumLight += transmittance * sky;';
  expect(GEODESIC_RAYMARCH_FRAG).toContain(end);
  const probe = GEODESIC_RAYMARCH_FRAG.replace(end, end + ' if (escaped) accumLight = skyDir + 2.0;')
    .replace('accumLight += jetLight(rayDir, horizonDist, transmittance);', '');
  const [row] = await renderRows(probe, [{
    width: WIDTH, output: 0,
    uniforms: {
      uCamPos: { type: '3f', value: [0, 0, -D] },
      uCamBasis: { type: 'mat3', value: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      uTanHalfFov: { type: '1f', value: [TAN / WIDTH] },
      uAspect: { type: '1f', value: [WIDTH] },
      uResolution: { type: '2f', value: [WIDTH, 1] },
      uBhCount: { type: '1i', value: [1] },
      'uBhPosRs[0]': { type: '4f', value: [0, 0, 0, 1] },
    },
  }]);
  const ratios: [number, number][] = [];
  for (let x = 0; x < WIDTH; x++) {
    const tan = ((2 * x + 1) / WIDTH - 1) * TAN;
    const a = Math.atan(Math.abs(tan)), b = D * Math.sin(a);
    if (b < 20) continue;
    const dir = [row[4 * x] - 2, row[4 * x + 2] - 2];
    const bend = a - Math.atan2(Math.abs(dir[0]), dir[1]) * Math.sign(dir[0] * tan);
    // 15 pi / 16 (rs / b)^2 is the second order (Keeton & Petters 2005, doi 10.1103/PhysRevD.72.104006).
    ratios.push([b, bend / ((1 + Math.cos(a)) / b + (15 * Math.PI) / 16 / b ** 2)]);
  }
  console.log([20, 28, 31, 36, 40, 60, 100, 200, 360].map((at) => {
    const [b, r] = ratios.reduce((p, q) => (Math.abs(q[0] - at) < Math.abs(p[0] - at) ? q : p));
    return `b=${b.toFixed(0)}: ${r.toFixed(3)}`;
  }).join('  '));
  for (const [b, ratio] of ratios) if (b > 20) expect(Math.abs(ratio - 1), `b=${b}`).toBeLessThan(0.02);
}, 120_000);
