/**
 * @law Colour of a black body: the Planck spectrum weighted with the CIE 1931 colour matching
 *      functions (multi-lobe fit of Wyman, Sloan & Shirley 2013), converted to sRGB.
 * Source: https://arxiv.org/abs/2101.06254 (Harre & Heller 2021, digital colour codes of stars)
 */
import { describe, expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { cut } from './shader.fixture.ts';

const probe = `precision highp float;
uniform float uKelvin;
out vec4 outColor;
${cut('vec3 blackbodyRGB(', 'return pow(vec3(r, g, b)')}}
void main() { outColor = vec4(blackbodyRGB(uKelvin), 1.0); }`;

const lobe = (l: number, mu: number, below: number, above: number) =>
  Math.exp(-0.5 * ((l - mu) / (l < mu ? below : above)) ** 2);
const srgb = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

function reference(kelvin: number) {
  let X = 0, Y = 0, Z = 0;
  for (let l = 360; l <= 830; l++) {
    const planck = l ** -5 / Math.expm1(1.438777e7 / (l * kelvin)); // hc/k in nm K
    X += planck * (1.056 * lobe(l, 599.8, 37.9, 31) + 0.362 * lobe(l, 442, 16, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2));
    Y += planck * (0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1));
    Z += planck * (1.217 * lobe(l, 437, 11.8, 36) + 0.681 * lobe(l, 459, 26, 13.8));
  }
  const rgb = [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z,
    0.0557 * X - 0.204 * Y + 1.057 * Z].map((v) => Math.max(v, 0));
  return rgb.map((v) => v / Math.max(...rgb));
}

describe('black body colour', () => {
  it('matches the Planck spectrum seen by the eye from 1500 to 30000 K', async () => {
    const kelvin = [1500, 2000, 3000, 4000, 5000, 6000, 6500, 7000, 8000, 10000, 15000, 20000, 30000];
    const rows = await renderRows(probe, kelvin.map((k) => ({
      width: 1, output: 0, uniforms: { uKelvin: { type: '1f' as const, value: [k] } },
    })));
    let worst = 0;
    kelvin.forEach((k, i) => {
      const top = Math.max(...rows[i].slice(0, 3));
      reference(k).forEach((v, c) => { worst = Math.max(worst, Math.abs(srgb(rows[i][c] / top) - srgb(v))); });
    });
    console.log('black body colour: worst sRGB channel difference', worst.toFixed(3));
    // Measured 0.062, in the faint green of 2000 K: the shader uses a curve fit and a 2.2 gamma.
    expect(worst).toBeLessThan(0.07);
  }, 120_000);
});
