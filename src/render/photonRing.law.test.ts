/**
 * @law Lensed light of a non-spinning hole piles up around the critical impact parameter b_c = 3√3 M:
 *      the lensing ring spans 5.02 M to 6.17 M. The engine draws a narrower ring just outside b_c.
 * Source: https://arxiv.org/abs/1906.00873 (Gralla, Holz & Wald 2019)
 */
import { describe, expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { cut } from './shader.fixture.ts';

const probe = `precision highp float;
uniform float uAngle;
uniform vec4 uBhPosRs[4];
uniform vec4 uBhDiskNormalSpin[4];
uniform vec4 uBhDiskParams[4];
const vec3 uCamPos = vec3(0.0);
const int uBhCount = 1;
const float uDiskTempScale = 1.0, uDopplerStrength = 0.0, uDiskDensity = 1.0;
out vec4 outColor;
vec3 blackbodyRGB(float tempK) { return vec3(1.0); }
${cut('vec3 photonRing(', 'return light;')}}
void main() { outColor = vec4(photonRing(vec3(sin(uAngle), 0.0, cos(uAngle))), 1.0); }`;

describe('photon ring', () => {
  it('peaks 2.5% outside the critical curve, inside the lensing ring', async () => {
    const D = 60, M = 0.5, critical = 3 * Math.sqrt(3) * M; // rs = 2M = 1
    // Impact parameters from 4.6 M to 6.4 M, seen by a static observer at distance D.
    const bs = Array.from({ length: 361 }, (_, i) => (4.6 + i * 0.005) * M);
    const rows = await renderRows(probe, bs.map((b) => ({
      width: 1, output: 0,
      uniforms: {
        uAngle: { type: '1f' as const, value: [Math.asin((b * Math.sqrt(1 - (2 * M) / D)) / D)] },
        'uBhPosRs[0]': { type: '4f' as const, value: [0, 0, D, 2 * M] },
        'uBhDiskNormalSpin[0]': { type: '4f' as const, value: [0, 1, 0, 1] },
        'uBhDiskParams[0]': { type: '4f' as const, value: [2.6, 9, 6000, 0] },
      },
    })));
    const light = rows.map((r) => r[0]), top = Math.max(...light);
    const peak = bs[light.indexOf(top)];
    const bright = bs.filter((_, i) => light[i] > top / 2);
    console.log('photon ring: peak', (peak / M).toFixed(3), 'M, half maximum', (bright[0] / M).toFixed(2), 'to', (bright[bright.length - 1] / M).toFixed(2), 'M, critical', (critical / M).toFixed(3), 'M');
    expect(bright[0]).toBeGreaterThan(critical);
    expect(bright[bright.length - 1]).toBeLessThan(6.17 * M);
    // Recorded: 2.5% outside b_c. The paper's strict photon ring (three crossings) is 5.19 to 5.23 M.
    expect(Math.abs(peak / (1.025 * critical) - 1)).toBeLessThan(0.003);
  }, 120_000);
});
