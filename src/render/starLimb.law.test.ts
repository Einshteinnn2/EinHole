/**
 * @law Light comes from matter. Beside its photosphere a star shows nothing: the corona is far
 *      too faint to be seen outside an eclipse. A pixel the silhouette crosses is covered in part,
 *      also for the light drawn behind the star afterwards. Granules are about 1/700 of a solar
 *      radius, far below a pixel here, so the disc shows limb darkening and no grain.
 * Source: https://doi.org/10.1093/mnras/81.5.361 (Milne 1921, the limb); corona:
 *         https://scied.ucar.edu/solar-corona; granules: https://doi.org/10.12942/lrsp-2009-2
 */
import { describe, expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { cut } from './shader.fixture.ts';
import { GEODESIC_RAYMARCH_FRAG } from './shaders/geodesicRaymarch.glsl.ts';
import { PARTICLES_FRAG } from './shaders/particles.glsl.ts';
import { ACES_COMPOSITE_FRAG } from './shaders/postprocess.glsl.ts';
import { DEFAULT_RENDER_SETTINGS } from './types.ts';

const D = 15, WIDTH = 1024, TAN = 6 / D;

/** One row through the middle of a star of radius 1 seen from D, stretched along the row. */
async function pixelsOf(shift: number, stretch: number, output = 0, frag = GEODESIC_RAYMARCH_FRAG) {
  const [pixels] = await renderRows(frag.replace(/^#version.*\n/, ''), [{
    width: WIDTH, output,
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
  return pixels;
}

async function row(shift: number, stretch: number, frag?: string) {
  const pixels = await pixelsOf(shift, stretch, 0, frag);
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

  it('tells later passes which share of each pixel it hides', async () => {
    const pixel = 598, out = beyond(pixel, 1);
    for (const [at, share] of [[-3, 1], [0, 0.5], [0.25, 0.25], [2, 0]]) {
      const depth = await pixelsOf(out - at, 1, 1);
      expect(depth[4 * pixel + 3]).toBeCloseTo(share, 1);
      // The hidden share lies at the star, not at infinity.
      if (share) expect(depth[4 * pixel]).toBeLessThan(D);
    }
  }, 120_000);

  it('shows no grain: brightness only falls from the centre to the edge', async () => {
    const grainy = GEODESIC_RAYMARCH_FRAG.replace('float fbm3D(vec3 p) {', 'float fbm3D(vec3 p) { return fract(p.x * 1.7 + p.y);');
    const light = await row(0, 1, grainy);
    for (let i = WIDTH / 2; beyond(i + 1, 1) < -1; i++) expect(light[i + 1]).toBeLessThanOrEqual(light[i] + 1e-4);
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

// One parcel of disk gas, 20 from the camera, at the centre of its sprite.
const PARCEL: Record<string, string> = { vCamDist: '20', vAlive: '1', vWeight: '1', vShift: '1', vTemp: '8000', vStreak: '1,0' };

/** What that parcel adds to a pixel a star in front of it hides in part. */
async function sprite(share: number) {
  const probe = PARTICLES_FRAG.replace(/^#version.*\n/, '')
    .replace(/^(?:flat )?in (float|int|vec2|vec3) (\w+);/gm, (_, type, name) => `${type} ${name} = ${type}(${PARCEL[name] ?? '0'});`)
    .replace('texture(uHorizonDepth, screenUv)', `vec4(10.0, 0.0, 0.0, ${share.toFixed(2)})`)
    .replaceAll('gl_PointCoord', 'vec2(0.5)');
  const [pixel] = await renderRows(probe, [{ width: 1, output: 0, uniforms: {
    uBhCount: { type: '1i', value: [1] }, uOpacity: { type: '1f', value: [1] },
  } }]);
  return pixel[0];
}

describe('what a star hides', () => {
  it('dims a sprite behind it by the share of the pixel it fills, never in one hard step', async () => {
    const open = await sprite(0), half = await sprite(0.5);
    expect(half).toBeLessThan(0.5 * open);
    expect(half).toBeGreaterThan(0);
    expect(await sprite(1)).toBe(0);
  }, 120_000);
});

/** The value on the screen of one linear colour: the real last pass at the default exposure. */
async function shown(colours: number[][]) {
  const frag = ACES_COMPOSITE_FRAG.replace(/^#version.*\n/, '')
    .replace('texture(uSceneHdr, uv).rgb', 'uColour');
  const pixels = await renderRows(frag.replace('void main', 'uniform vec3 uColour;\nvoid main'), colours.map((value) => (
    { width: 1, output: 0, uniforms: {
      uColour: { type: '3f' as const, value },
      uExposure: { type: '1f' as const, value: [DEFAULT_RENDER_SETTINGS.exposure] },
    } })));
  return pixels.map(([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b);
}

describe('the star on the screen', () => {
  it('is not clipped to white: the limb is seen darker than the centre', async () => {
    const linear = await pixelsOf(0, 1);
    const radius = WIDTH / 2 - beyond(WIDTH / 2, 1);
    const at = (r: number) => [0, 1, 2].map((c) => linear[4 * Math.round(WIDTH / 2 + r * radius) + c]);
    const [centre, limb] = await shown([at(0), at(0.95)]);
    expect(centre).toBeLessThan(0.92);
    expect(limb / centre).toBeLessThan(0.92);
  }, 120_000);
});
