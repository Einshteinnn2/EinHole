/**
 * LAW: an eye or a lens scatters a fixed small part of all light into a wide veil. It has no
 *      threshold and it makes no light: what lands around a source is taken from the source.
 * Source: https://doi.org/10.1364/JOSA.12.000271 (Holladay 1926, the inverse-square veil);
 *         https://doi.org/10.1145/218380.218466 (Spencer et al. 1995, the eye's point spread)
 */
import { describe, expect, it } from 'vitest';
import { renderRows, type Uniforms } from './glsl.fixture.ts';
import { ACES_COMPOSITE_FRAG, BRIGHT_PASS_FRAG, KAWASE_UP_FRAG } from './shaders/postprocess.glsl.ts';

const vec3 = (value: number) => ({ type: '3f' as const, value: [value, value, value] });
const float = (value: number) => ({ type: '1f' as const, value: [value] });

/** One pixel of a pass whose textures are replaced by plain colours. */
async function pixel(frag: string, lookups: [string, string][], uniforms: Uniforms) {
  let probe = frag.replace(/^#version.*\n/, '').replace(/texture\(uSource, vUv\)\.a\b/g, 'uFlag.x')
    .replace(/texture\(uSceneHdr, uv\)\.a\b/g, 'uFlag.x');
  for (const [texture, colour] of lookups) probe = probe.replace(new RegExp(`texture\\(${texture}, [^()]*(\\([^()]*\\))?[^()]*\\)\\.rgb`, 'g'), colour);
  const names = [...new Set(lookups.map(([, colour]) => `uniform vec3 ${colour};\n`)), 'uniform vec3 uFlag;\n'].join('');
  const [out] = await renderRows(probe.replace('void main', `${names}void main`), [{ width: 1, output: 0, uniforms }]);
  return out[0];
}

describe('the veil of glare', () => {
  it('spreads faint light as well as bright light', async () => {
    const out = await pixel(BRIGHT_PASS_FRAG, [['uSource', 'uColour']], {
      uColour: vec3(0.1), uFlag: vec3(1),
    });
    expect(out).toBeCloseTo(0.1, 5);
  }, 120_000);

  it('weighs the blurs of all widths, so none of them is lost', async () => {
    const out = await pixel(KAWASE_UP_FRAG, [['uSource', 'uPrev'], ['uAdd', 'uNow']], {
      uPrev: vec3(1), uNow: vec3(3), uBelow: float(0.5), uWeight: float(0.25),
    });
    expect(out).toBeCloseTo(0.5 * 1 + 0.25 * 3, 5);
  }, 120_000);

  it('makes no light: an even field looks the same with the veil and without', async () => {
    const show = (share: number) => pixel(ACES_COMPOSITE_FRAG, [['uSceneHdr', 'uField'], ['uBloomHdr', 'uField']], {
      uField: vec3(0.5), uBloomIntensity: float(share), uExposure: float(1),
    });
    expect(await show(0.09)).toBeCloseTo(await show(0), 5);
  }, 120_000);

  // The surface of a star is shown through a dark filter; its glare is not. Scene alpha above 1
  // holds the light of that surface in the pixel.
  it('comes from the full brightness of a star surface and does not wash that surface out', async () => {
    const glare = await pixel(BRIGHT_PASS_FRAG, [['uSource', 'uColour']], { uColour: vec3(0.5), uFlag: vec3(2) });
    expect(glare).toBeGreaterThan(2);
    const show = (flag: number, bloom: number) => pixel(ACES_COMPOSITE_FRAG, [['uSceneHdr', 'uField'], ['uBloomHdr', 'uVeil']], {
      uField: vec3(0.5), uVeil: vec3(bloom), uFlag: vec3(flag), uBloomIntensity: float(0.09), uExposure: float(1),
    });
    expect(await show(2, 5)).toBeCloseTo(await show(2, 0.5), 5);
    expect(await show(1, 5)).toBeGreaterThan(await show(1, 0.5));
  }, 120_000);

  it('does not multiply light that lies in front of a star surface', async () => {
    // 0.5 of the surface and 1.0 of gas before it: only the surface counts a hundred times.
    const out = await pixel(BRIGHT_PASS_FRAG, [['uSource', 'uColour']], { uColour: vec3(1.5), uFlag: vec3(1.5) });
    expect(out).toBeCloseTo(1.5 + 99 * 0.5, 4);
  }, 120_000);
});

describe('the edge of a star surface', () => {
  // A pixel the silhouette barely covers holds little of the surface, but the veil of light is
  // there as beside it. Without it a dark ring is drawn around the star.
  it('is never darker than the veil alone', async () => {
    const show = (light: number, flag: number, share: number) => pixel(ACES_COMPOSITE_FRAG, [['uSceneHdr', 'uField'], ['uBloomHdr', 'uVeil']], {
      uField: vec3(light), uVeil: vec3(2), uFlag: vec3(flag), uBloomIntensity: float(share), uExposure: float(1),
    });
    expect(await show(0.05, 1.05, 0.09)).toBeCloseTo(await show(0.09 * 2, 1, 0), 4);
  }, 120_000);
});
