/**
 * @law Frequency shift of gas on a circular orbit around a non-spinning hole, seen far away:
 *      g = √(1 − 3M/r) / (1 − Ω·b), Ω = √(M/r³), b = photon angular momentum about the orbit axis / energy.
 * Source: https://doi.org/10.1086/154033 (Cunningham 1975; here with the spin set to zero)
 *      Gravitational time dilation at rest: a clock at r runs at √(1 − rs/r) of a far clock, so the
 *      light of a body there arrives red-shifted by that factor (measured by Pound & Rebka 1960).
 *      Tolerance: 5e-6 (32-bit float of the shader). Only lapseAt with one hole is checked.
 * Source: https://doi.org/10.1103/PhysRevLett.4.337
 */
import { describe, expect, it } from 'vitest';
import { createSeededRng } from '../physics/rng.ts';
import { renderRows } from './glsl.fixture.ts';
import { cut } from './shader.fixture.ts';

const probe = `precision highp float;
uniform vec3 uRel;      // gas position relative to the hole, rs = 1
uniform vec3 uRay;      // ray direction, camera towards gas
uniform vec3 uNormal;
out vec4 outColor;
const float uDopplerStrength = 1.0, cameraLapse = 1.0, spinDir = 1.0;
${cut('vec3 localDirection(', 'return normalize')}}
void main() {
  vec3 rel = uRel, segment = uRay, normal = uNormal;
  vec3 planar = rel;
  float r = length(rel), R = r;
  ${cut('vec3 tangent = cross(normal', 'float g = mix(')}
  outColor = vec4(g);
}`;

type V = [number, number, number];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V): V => a.map((x) => x / Math.hypot(...a)) as V;

describe('disk redshift', () => {
  it('matches the Schwarzschild shift for 200 seeded orbits and rays', async () => {
    const rng = createSeededRng(3);
    const random = (): V => unit([rng() - 0.5, rng() - 0.5, rng() - 0.5]);
    const cases = Array.from({ length: 200 }, () => {
      const normal = random();
      const out = unit(cross(normal, random()));
      const r = 2.6 + 11 * rng(); // the disk: 2.6 to 13.5 rs
      return { rel: out.map((x) => x * r) as V, ray: random(), normal, r };
    });
    const rows = await renderRows(probe, cases.map((c) => ({
      width: 1, output: 0,
      uniforms: {
        uRel: { type: '3f', value: c.rel },
        uRay: { type: '3f', value: c.ray },
        uNormal: { type: '3f', value: c.normal },
      },
    })));
    let worst = 0;
    cases.forEach(({ rel, ray, normal, r }, i) => {
      const M = 0.5, f = 1 - 1 / r, out = unit(rel);
      const radial = dot(ray, out);
      const energy = Math.sqrt(radial ** 2 + f * (1 - radial ** 2));
      // The photon runs against the traced ray.
      const b = -dot(cross(rel, ray), normal) / energy;
      const g = Math.sqrt(1 - (3 * M) / r) / (1 - Math.sqrt(M / r ** 3) * b);
      worst = Math.max(worst, Math.abs(rows[i][0] / g - 1));
    });
    console.log('disk redshift: worst relative difference', worst.toExponential(2));
    expect(worst).toBeLessThan(1e-4); // single-precision GPU arithmetic
  }, 120_000);
});

const clock = `precision highp float;
uniform float uR;
out vec4 outColor;
const int uBhCount = 1;
const vec4 uBhPosRs[4] = vec4[4](vec4(0.0, 0.0, 0.0, 2.0), vec4(0.0), vec4(0.0), vec4(0.0));
${cut('float lapseAt(vec3 p) {', 'return sqrt')}}
void main() { outColor = vec4(lapseAt(vec3(uR, 0.0, 0.0))); }`;

describe('gravitational time dilation', () => {
  it('slows a clock by √(1 − rs/r): slower closer to the hole', async () => {
    const radii = [4, 6, 11, 22, 200];
    const rows = await renderRows(clock, radii.map((r) => ({
      width: 1, output: 0, uniforms: { uR: { type: '1f' as const, value: [r] } },
    })));
    radii.forEach((r, i) => expect(rows[i][0]).toBeCloseTo(Math.sqrt(1 - 2 / r), 5));
  }, 120_000);
});
