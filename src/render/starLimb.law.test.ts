/**
 * @law Light comes from matter. Beside its photosphere a star shows nothing: the corona is far
 *      too faint to be seen outside an eclipse. A pixel the silhouette crosses is covered in part,
 *      also for the light drawn behind the star afterwards. Granules are about 1/700 of a solar
 *      radius, far below a pixel here, so the disc shows limb darkening and no grain.
 * Source: https://doi.org/10.1007/BF00712494 (Neckel & Labs 1994, the limb); corona:
 *         https://scied.ucar.edu/solar-corona; tips: https://doi.org/10.1051/0004-6361/201117252; granules: https://doi.org/10.12942/lrsp-2009-2
 */
import { describe, expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { cut } from './shader.fixture.ts';
import { GEODESIC_RAYMARCH_FRAG } from './shaders/geodesicRaymarch.glsl.ts';
import { BODY_FRAG, PARTICLES_FRAG } from './shaders/particles.glsl.ts';
import { ACES_COMPOSITE_FRAG } from './shaders/postprocess.glsl.ts';
import { DEFAULT_RENDER_SETTINGS } from './types.ts';

const D = 15, WIDTH = 1024, TAN = 6 / D;

/** One row through the middle of a star of radius 1 seen from D, stretched along the row. */
async function pixelsOf(shift: number, stretch: number, output = 0, frag = GEODESIC_RAYMARCH_FRAG, approach = 0, axis = [1, 0, 0],
  // A hole too small to bend anything, far off the row.
  hole = [0, 40, 0, 0.001]) {
  const [pixels] = await renderRows(frag.replace(/^#version.*\n/, ''), [{
    width: WIDTH, output,
    uniforms: {
      uCamPos: { type: '3f', value: [0, 0, -D] },
      uCamBasis: { type: 'mat3', value: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      uTanHalfFov: { type: '1f', value: [TAN] },
      uAspect: { type: '1f', value: [1] },
      uResolution: { type: '2f', value: [WIDTH, WIDTH] },
      uBhCount: { type: '1i', value: [1] },
      'uBhPosRs[0]': { type: '4f', value: hole },
      'uBhDiskNormalSpin[0]': { type: '4f', value: [0, 1, 0, 1] },
      // The shift is in pixels along the row.
      uStarPosRadius: { type: '4f', value: [shift * TAN * D * 2 / WIDTH, 0, 0, 1] },
      uStarAxisStretch: { type: '4f', value: [...axis, stretch] },
      // Toward the camera, as a share of the speed of light: the light is beamed and blueshifted.
      uStarVelocityTemp: { type: '4f', value: [0, 0, -approach, 5800] },
      uLightSpeed: { type: '1f', value: [1] },
      uDopplerStrength: { type: '1f', value: [1] },
    },
  }]);
  return pixels;
}

async function row(shift: number, stretch: number, frag?: string, approach?: number) {
  const pixels = await pixelsOf(shift, stretch, 0, frag, approach);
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
      // The colour target holds that surface's light in alpha, for the glare. The probe has no
      // sky or gas, so it is all the light of the pixel.
      const colour = await pixelsOf(out - at, 1);
      expect(colour[4 * pixel + 3] - 1).toBeCloseTo(Math.max(...colour.slice(4 * pixel, 4 * pixel + 3)), 2);
      // The hidden share lies at the star, not at infinity.
      if (share) expect(depth[4 * pixel]).toBeLessThan(D);
    }
  }, 120_000);

  it('keeps its limb darkening when beaming lifts the light past the exposure of the screen', async () => {
    // At mu 0.5 the measured law (test below) leaves 0.84, 0.81 and 0.73 of the centre.
    for (const approach of [0, 0.3]) {
      const pixels = await pixelsOf(0, 1, 0, GEODESIC_RAYMARCH_FRAG, approach);
      const centre = WIDTH / 2, half = centre + Math.round(Math.sqrt(0.75) / Math.sqrt(D * D - 1) / TAN * WIDTH / 2);
      // Linear light after the tone curve of the last pass, which the surface was inverted from.
      const shown = (i: number) => {
        const x = pixels[4 * i + 2] * 1.08;
        return Math.min(1, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
      };
      expect(shown(half) / shown(centre)).toBeLessThan(0.85);
    }
  }, 120_000);

  it('shows no grain: brightness only falls from the centre to the edge', async () => {
    const grainy = GEODESIC_RAYMARCH_FRAG.replace('float fbm3D(vec3 p) {', 'float fbm3D(vec3 p) { return fract(p.x * 1.7 + p.y);');
    const light = await row(0, 1, grainy);
    for (let i = WIDTH / 2; beyond(i + 1, 1) < -1; i++) expect(light[i + 1]).toBeLessThanOrEqual(light[i] + 1e-4);
  }, 120_000);
});

/** Run one law of the shader on a row of inputs. */
async function law(name: string, call: string, width: number, type = 'float') {
  const source = cut(`${type} ${name}(`, '\n}');
  const probe = `precision highp float;\n${source}}\nin vec2 vUv;\nout vec4 outColor;\nvoid main() { float x = vUv.x; outColor = vec4(${call}); }`;
  const [row] = await renderRows(probe, [{ width, output: 0, uniforms: {} }]);
  return Array.from({ length: width }, (_, i) => ({ x: (i + 0.5) / width, y: row[4 * i] }));
}

describe('what shades a star', () => {
  // Source: https://doi.org/10.1007/BF00712494 (Neckel & Labs 1994, measured on the Sun), in the
  // power-law form of Hestroffer & Magnan 1998 (A&A 333, 338): I(mu)/I(1) = mu^alpha,
  // alpha = -0.023 + 0.292 / wavelength in micrometres. Down to mu 0.3 the two agree to 0.06.
  it('darkens the limb as the Sun does, more in blue than in red, so the edge turns orange', async () => {
    for (const [channel, micrometres] of [['r', 0.61], ['g', 0.55], ['b', 0.465]] as const) {
      const alpha = -0.023 + 0.292 / micrometres;
      const curve = await law('limbDarkening', `limbDarkening(x).${channel}`, 64, 'vec3');
      for (const { x, y } of curve.filter((p) => p.x >= 0.3)) expect(Math.abs(y - x ** alpha)).toBeLessThan(0.06);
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
    // Down to a gravity of 0.3 the law holds exactly; below it the shader eases to a floor.
    for (const { x, y } of await law('gravityDarkening', 'gravityDarkening(x, 1.7, 9000.0)', 8)) {
      expect(y).toBeCloseTo((1 - 2 * (1 - 1 / 1.7) * (1.5 * x * x - 0.5)) ** 0.25, 4);
    }
    // Past the break-up point the first-order law has no gravity left: no flat cap with a rim.
    const torn = await law('gravityDarkening', 'gravityDarkening(x, 2.8, 5600.0)', 64);
    const steps = torn.slice(1).map((p, i) => p.y - torn[i].y);
    expect(Math.max(...steps.slice(1).map((s, i) => Math.abs(s - steps[i])))).toBeLessThan(0.002);
    const [round] = await law('gravityDarkening', 'gravityDarkening(1.0, 1.0, 9000.0)', 1);
    expect(round.y).toBe(1);
  }, 120_000);
});

// One parcel of disk gas, 20 from the camera, at the centre of its sprite.
const PARCEL: Record<string, string> = { vCamDist: '20', vAlive: '1', vWeight: '1', vShift: '1', vTemp: '8000', vStreak: '1,0' };

/** What that parcel adds to one screen pixel that lies halfway between two trace texels. */
async function sprite(left: number, right = left) {
  const probe = PARTICLES_FRAG.replace(/^#version.*\n/, '')
    .replace(/^(?:flat )?in (float|int|vec2|vec3) (\w+);/gm, (_, type, name) => `${type} ${name} = ${type}(${PARCEL[name] ?? '0'});`)
    .replace(/^vec2 traceSize\(\).*$/m, 'vec2 traceSize() { return vec2(2.0, 1.0); }')
    .replace(/^vec4 traceTexel\(ivec2 p\).*$/m,
      `vec4 traceTexel(ivec2 p) { return vec4(10.0, 0.0, 0.0, p.x < 1 ? ${left.toFixed(2)} : ${right.toFixed(2)}); }`)
    .replaceAll('gl_PointCoord', 'vec2(0.5)');
  const [pixel] = await renderRows(probe, [{ width: 1, output: 0, uniforms: {
    uBhCount: { type: '1i', value: [1] }, uOpacity: { type: '1f', value: [1] },
    uResolution: { type: '2f', value: [1, 1] },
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

  // The trace runs below screen resolution: a nearest lookup would draw the edge in its blocks.
  it('blends the trace texels around a screen pixel, so the edge has no block steps', async () => {
    const open = await sprite(0);
    expect(open).toBeGreaterThan(0);
    expect(await sprite(0, 1) / open).toBeCloseTo(0.5, 2);
  }, 120_000);
});

/** The value on the screen of one linear colour: the real last pass at the default exposure. */
async function shown(colours: number[][]) {
  const frag = ACES_COMPOSITE_FRAG.replace(/^#version.*\n/, '')
    .replace('texture(uSceneHdr, uv).rgb', 'uColour')
    // Inside a disc much wider than a pixel the veil sees the same light as the pixel itself.
    .replace('texture(uBloomHdr, uv).rgb', 'uColour');
  const pixels = await renderRows(frag.replace('void main', 'uniform vec3 uColour;\nvoid main'), colours.map((value) => (
    { width: 1, output: 0, uniforms: {
      uColour: { type: '3f' as const, value },
      uExposure: { type: '1f' as const, value: [DEFAULT_RENDER_SETTINGS.exposure] },
    } })));
  return pixels.map(([r, g, b]) => ({ r, g, b, light: 0.2126 * r + 0.7152 * g + 0.0722 * b }));
}

describe('the star on the screen', () => {
  // The surface has its own exposure, as through a dark filter: the screen carries the limb law.
  // The temperature alone sets the colour (black body table: vendian.org/mncharity/dir3/blackbody).
  it('is bright and not clipped at the centre, and the limb is darker and redder', async () => {
    const linear = await pixelsOf(0, 1);
    const radius = -beyond(WIDTH / 2, 1);
    const at = (r: number) => [0, 1, 2].map((c) => linear[4 * Math.round(WIDTH / 2 + r * radius) + c]);
    const [centre, limb] = await shown([at(0), at(0.95)]);
    expect(Math.max(centre.r, centre.g, centre.b)).toBeGreaterThan(0.9);
    expect(Math.max(centre.r, centre.g, centre.b)).toBeLessThan(0.99);
    expect(limb.light / centre.light).toBeLessThan(0.85);
    expect(limb.b / limb.r).toBeLessThan(0.95 * (centre.b / centre.r));
  }, 120_000);
});

/** A star that is drawn as a mesh, as every star is when there are two: its light at each mu. */
async function meshStar(width: number, approach = 0, tide = [1, 0, 0, 1]) {
  const probe = BODY_FRAG.replace(/^#version.*\n/, '')
    .replace('in vec2 vUv;\nin vec3 vNormalWorld;', 'in vec2 vUv;\n#define vNormalWorld vec3(sqrt(1.0 - vUv.x * vUv.x), 0.0, vUv.x)')
    .replace('in vec3 vWorldPos;', 'const vec3 vWorldPos = vec3(0.0);')
    .replace('in vec3 vMaterial;', '#define vMaterial vNormalWorld')
    .replace('in float vCamDist;', 'const float vCamDist = 20.0;')
    .replace('texture(uHorizonDepth, screenUv)', 'vec4(0.0)');
  const [pixels] = await renderRows(probe, [{ width, output: 0, uniforms: {
    uCamPos: { type: '3f', value: [0, 0, 20] }, uResolution: { type: '2f', value: [width, 1] },
    uIsStar: { type: '1f', value: [1] }, uTempK: { type: '1f', value: [5800] },
    uBeta: { type: '3f', value: [0, 0, approach] }, uDopplerStrength: { type: '1f', value: [1] }, uTide: { type: '4f', value: tide },
  } }]);
  return Array.from({ length: width }, (_, i) => [pixels[4 * i], pixels[4 * i + 1], pixels[4 * i + 2]]);
}

describe('the second star', () => {
  it('shows on the screen what the traced star shows: same centre, same limb', async () => {
    const mesh = await meshStar(64);
    const traced = await pixelsOf(0, 1);
    const radius = -beyond(WIDTH / 2, 1);
    const at = (r: number) => [0, 1, 2].map((c) => traced[4 * Math.round(WIDTH / 2 + r * radius) + c]);
    // At 0.95 of the radius mu is 0.312, which lies between the mesh samples 19 and 20.
    const edge = mesh[19].map((v, c) => (v + mesh[20][c]) / 2);
    const [one, two, oneRim, twoRim] = await shown([at(0), mesh[63], at(0.95), edge]);
    expect(two.light).toBeCloseTo(one.light, 2);
    expect(twoRim.light).toBeCloseTo(oneRim.light, 2);
    expect(Math.max(two.r, two.g, two.b)).toBeLessThan(0.99);
  }, 120_000);

  // Which of two stars is traced changes when one is torn apart: the other must not jump.
  it('dims and reddens with its speed as the traced star does', async () => {
    const rest = await meshStar(64);
    for (const approach of [-0.2, 0.2]) {
      const [one, two, still] = await shown([
        Array.from((await pixelsOf(0, 1, 0, GEODESIC_RAYMARCH_FRAG, approach)).slice(4 * WIDTH / 2, 4 * WIDTH / 2 + 3)),
        (await meshStar(64, approach))[63], rest[63]]);
      expect(two.light).toBeCloseTo(one.light, 2);
      expect(two.b / two.r).toBeCloseTo(one.b / one.r, 2);
      expect(Math.sign(two.light - still.light)).toBe(Math.sign(approach));
    }
  }, 120_000);

  // Schwarzschild: light from radius r reaches the camera shifted by sqrt((1-rs/r)/(1-rs/rCam)).
  it('reddens near a hole as much as a receding star with the same shift', async () => {
    // The hole lies straight behind the star, so the ray to the disc centre is not bent.
    const rs = 2, behind = 6;
    const g = Math.sqrt((1 - rs / (behind + 1)) / (1 - rs / (behind + D)));
    const centre = async (approach: number, hole?: number[]) => Array.from((await pixelsOf(0, 1, 0,
      GEODESIC_RAYMARCH_FRAG, approach, undefined, hole)).slice(4 * WIDTH / 2, 4 * WIDTH / 2 + 3));
    // The radial speed whose Doppler shift is g.
    const [one, two, far] = await shown([await centre(0, [0, 0, behind, rs]),
      await centre((g * g - 1) / (g * g + 1)), await centre(0)]);
    expect(one.light).toBeCloseTo(two.light, 2);
    expect(one.light).toBeLessThan(0.95 * far.light);
  }, 120_000);

  // A stretched tip is cooler (von Zeipel), whichever way the star is drawn.
  it('darkens a stretched tip as the traced star does', async () => {
    const traced = await pixelsOf(0, 1.5, 0, GEODESIC_RAYMARCH_FRAG, 0, [0, 0, 1]);
    const centre = [0, 1, 2].map((c) => traced[4 * (WIDTH / 2) + c]);
    const tip = await meshStar(64, 0, [0, 0, 1, 1.5]);
    const [one, two, round] = await shown([centre, tip[63], (await meshStar(64))[63]]);
    expect(two.light).toBeCloseTo(one.light, 2);
    expect(two.light).toBeLessThan(0.95 * round.light);
  }, 120_000);

  // A stellar surface outshines all around it: a camera exposed for the scene shows it near white,
  // also when it recedes at a sixth of the speed of light (frequency ratio 0.85).
  it('is not grey when it recedes', async () => {
    const [star] = await shown([(await meshStar(64, -0.16))[63]]);
    expect(Math.max(star.r, star.g, star.b)).toBeGreaterThan(0.9);
  }, 120_000);
});
