/**
 * @law Gas that glows also absorbs: along a ray I = S (1 - exp(-tau)). Stacked debris parcels
 *      never outshine their source function, and their optical depth follows mass, not sprite size.
 * Source: https://doi.org/10.1002/9783527618170 (Rybicki & Lightman 1979, sec. 1.4)
 * @law Gas torn from a star leaves at the surface temperature T* and cools to min(T*, 5000 K),
 *      where hydrogen recombines. Opaque, it shows B(T)/B(T*) of the star's centre at 550 nm:
 *      never more than the star, whatever the engine's shock temperature of the parcel.
 * Source: https://doi.org/10.1088/0004-637X/714/1/155 (Kasen & Ramirez-Ruiz 2010)
 * Source: https://doi.org/10.1093/mnras/stad1347 (Coughlin 2023: the stream is very opaque)
 * @law The optical depth of a gas parcel is a property of the gas: a camera that comes closer sees
 *      it larger, not more opaque.
 * Source: https://doi.org/10.1002/9783527618170 (Rybicki & Lightman 1979, sec. 1.3-1.4: intensity
 *      and tau do not depend on the distance of the observer)
 * @law Torn gas that is squeezed heats and gas let go cools: its shown temperature is the stream's
 *      temperature times the engine's adiabatic factor (rho / rho_before)^(2/3).
 * Source: https://doi.org/10.1093/mnras/stv1290 (Tsukamoto et al. 2015, section 1)
 * @law A mass-transfer stream of stellar gas is optically thick (tau = kappa Sigma >= 1). With a
 *      solar mass as the mass unit and Algol's 13.3 solar radii drawn as 4 units, tau >= 1 needs
 *      only about 1e-6 cm2/g, far below the opacity of stellar gas.
 * Source: https://doi.org/10.1086/428642 (Ferguson et al. 2005: opacities of cool stellar gas)
 * Source: https://doi.org/10.1086/153614 (Lubow & Shu 1975: stream from the inner point)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from '../physics/engine.ts';
import { loadScenePreset } from '../scenes/presets.ts';
import { renderRows } from './glsl.fixture.ts';
import { STAR_LIGHT_GLSL } from './shaders/geodesicRaymarch.glsl.ts';
import { PARTICLES_FRAG, PARTICLES_VERT } from './shaders/particles.glsl.ts';

/** The shader's own text between two markers, so the real formula is tested. */
function cut(source: string, from: string, to: string) {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`shader no longer has: ${from}`);
  return source.slice(a, source.indexOf('\n', b) + 1);
}
const one = (name: string, value: number) => ({ [name]: { type: '1f' as const, value: [value] } });

describe('tidal debris light', () => {
  it('shows the Algol stream the engine sheds as opaque gas', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'algol', 25_000);
    for (let s = 0; s < 20 * 60; s++) engine.step(1 / 60);
    const p = engine.particles;
    let mass = 0;
    for (let i = 0; i < p.count; i++) if ((p.flags[i] & 3) === 3) mass += p.mass[i];
    const [a, b] = engine.bodies;
    // The column of a strip from surface to surface, a tenth of the separation wide (c_s / Omega).
    const apart = Math.hypot(a.posX - b.posX, a.posY - b.posY, a.posZ - b.posZ);
    const strip = (apart - a.radius - b.radius) * 0.1 * apart;
    const kappa = Number(/const float DEBRIS_OPACITY = ([\d.]+);/.exec(PARTICLES_VERT)?.[1]);
    expect(kappa * mass / strip).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it('composes to S (1 - exp(-tau)) however many parcels are stacked', async () => {
    // The whole particle shader, with its varyings fed in and the sprite sampled at its centre.
    const probe = PARTICLES_FRAG.replace(/^(flat )?in /gm, 'uniform ').replace(/gl_PointCoord/g, 'vec2(0.5)');
    const parcel = 0.17, counts = [1, 5, 40, 2400];
    const [[r, g, b, a]] = await renderRows(probe, [{
      width: 1, output: 0,
      uniforms: {
        ...one('vAlive', 1), ...one('vTidal', 1), ...one('vDepth', parcel), ...one('vTemp', 10000),
        ...one('vShift', 1), ...one('uOpacity', 1), ...one('vDonorKelvin', 0), ...one('vSqueeze', 1),
        vStreak: { type: '2f' as const, value: [1, 0] },
        uResolution: { type: '2f' as const, value: [1, 1] },
      },
    }]);
    expect(Math.abs(a - (1 - Math.exp(-parcel)))).toBeLessThan(1e-4); // it absorbs what it covers
    for (const channel of [r, g, b]) {
      let light = 0;
      for (const n of counts) {
        light = 0;
        for (let i = 0; i < n; i++) light = channel + light * (1 - a); // the renderer's premultiplied blend
        expect(light).toBeLessThanOrEqual((channel / a) * 1.0001);
        expect(Math.abs(light - (channel / a) * (1 - Math.exp(-n * parcel)))).toBeLessThan(1e-3);
      }
    }
  }, 120_000);

  // A white opaque patch over the ring was the star of the default scene after it broke up.
  it.each([
    [3798, 1], [4000, 1], [5772, 0.49], [10000, 0.07],
  ])('shows old gas of a %i K star at %f of the star centre, heated or not', async (star, share) => {
    const probe = PARTICLES_FRAG.replace(/^(flat )?in /gm, 'uniform ').replace(/gl_PointCoord/g, 'vec2(0.5)');
    const centre = `precision highp float;
uniform float uTempK;
out vec4 outColor;
${cut(PARTICLES_FRAG, 'vec3 blackbodyRGB', 'return pow(vec3(r, g, b)')}}
${STAR_LIGHT_GLSL}
void main() { outColor = vec4(starColour(uTempK, 1.0, 1.0, vec3(1.0)), 1.0); }`;
    // What the screen shows of a scene value: the tone curve of the last pass.
    const screen = (x: number) => { const v = 1.08 * x; return (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14); };
    const [surface] = await renderRows(centre, [{ width: 1, output: 0, uniforms: one('uTempK', star) }]);
    const brightest = (c: number[]) => Math.max(...c.slice(0, 3).map(screen));
    const seen = async (heated: number, age: number) => {
      const [[r, g, b, a]] = await renderRows(probe, [{
        width: 1, output: 0,
        uniforms: {
          ...one('vAlive', 1), ...one('vTidal', 1), ...one('vDepth', 12), ...one('vTemp', heated), ...one('vAge', age),
          ...one('vShift', 1), ...one('uOpacity', 1), ...one('vDonorKelvin', star), ...one('vSqueeze', 1),
          vStreak: { type: '2f' as const, value: [1, 0] },
          uResolution: { type: '2f' as const, value: [1, 1] },
        },
      }]);
      expect(a).toBeGreaterThanOrEqual(0.99);
      return [r / a, g / a, b / a];
    };
    for (const heated of [star, 11000]) {
      expect(Math.abs(brightest(await seen(heated, 9)) / brightest(surface) / share - 1)).toBeLessThan(0.1);
      // Fresh from the star it looks like the star: not brighter and not whiter in any channel.
      (await seen(heated, 0.1)).forEach((c, i) => expect(Math.abs(screen(c) - screen(surface[i]))).toBeLessThan(0.05));
      // Old gas is still there: no clock hides it (the alpha check inside `seen`).
      expect(Math.abs(brightest(await seen(heated, 60)) / brightest(surface) / share - 1)).toBeLessThan(0.1);
    }
  }, 120_000);

  // Gas with no donor star (a Roche stream, a torn planet): the engine's heat must not paint it white.
  it('shows donorless torn gas no hotter than recombining hydrogen', async () => {
    const probe = PARTICLES_FRAG.replace(/^(flat )?in /gm, 'uniform ').replace(/gl_PointCoord/g, 'vec2(0.5)');
    const seen = async (heated: number, factor = 1) => (await renderRows(probe, [{
      width: 1, output: 0,
      uniforms: {
        ...one('vAlive', 1), ...one('vTidal', 1), ...one('vDepth', 12), ...one('vTemp', heated), ...one('vAge', 0),
        ...one('vShift', 1), ...one('uOpacity', 1), ...one('vDonorKelvin', 0), ...one('vSqueeze', factor),
        vStreak: { type: '2f' as const, value: [1, 0] },
        uResolution: { type: '2f' as const, value: [1, 1] },
      },
    }]))[0];
    const hot = await seen(22000), recombining = await seen(5000);
    hot.forEach((c, i) => expect(c).toBeCloseTo(recombining[i], 3));
    // The engine's temperature has the compression factor already: the shader does not add it again.
    (await seen(5000, 2)).forEach((c, i) => expect(c).toBeCloseTo(recombining[i], 3));
  }, 120_000);

  it('spreads kappa times mass over the footprint, whatever the sprite size and stretch', async () => {
    const n = 64;
    const probe = `precision highp float;
uniform float uMass, uPx, uSize, uStretch;
out vec4 outColor;
${cut(PARTICLES_VERT, 'const float DEBRIS_OPACITY', 'return DEBRIS_OPACITY * mass')}}
void main() {
  int i = int(gl_FragCoord.x);
  vec2 d = (vec2(i % ${n}, i / ${n}) + 0.5) / ${n}.0 - 0.5;
  float r2 = dot(d, d), stretch = uStretch;
  vec2 along = vec2(1.0, 0.0), q = d;
  float u = dot(q, along);
  float v = dot(q, vec2(-along.y, along.x)) * stretch;
${cut(PARTICLES_FRAG, 'float e2 = u * u + v * v;', 'float fade =')}
${cut(PARTICLES_FRAG, 'float tau = vDepth', 'float tau = vDepth').replace(/vDepth/, 'parcelDepth(uMass, uPx, uSize, uStretch)').replace('* uOpacity', '')}
  outColor = vec4(r2 > 0.25 ? 0.0 : tau);
}`;
    const mass = 1.2e-4, px = 16, sprites = [[8, 1], [24, 1], [64, 1], [64, 2], [64, 5]];
    const rows = await renderRows(probe, sprites.map(([size, stretch]) => ({
      width: n * n, output: 0,
      uniforms: { ...one('uMass', mass), ...one('uPx', px), ...one('uSize', size), ...one('uStretch', stretch) },
    })));
    const kappa = Number(/DEBRIS_OPACITY = ([\d.]+)/.exec(PARTICLES_VERT)![1]);
    sprites.forEach(([size, stretch], k) => {
      let sum = 0;
      for (let i = 0; i < n * n; i++) sum += rows[k][4 * i];
      const total = (sum / (n * n)) * size * size; // optical depth times pixels
      console.log('debris parcel', size, 'px, stretch', stretch, ': kappa m recovered', (total / (px * px * mass * kappa)).toFixed(3));
      expect(Math.abs(total / (px * px * mass * kappa) - 1)).toBeLessThan(0.1);
    });
  }, 120_000);

  // The wax of a torn star seen from close: the clipped sprite made the same gas denser.
  it('keeps the optical depth of a parcel when the camera comes close', async () => {
    const block = cut(PARTICLES_VERT, 'float wantSize =', '* (aDonor < -1.5').replace('gl_PointSize =', 'float pointSize =');
    const probe = `precision highp float;
uniform float uZ, uPointSize, uPixelRatio;
uniform vec2 uResolution;
out vec4 outColor;
${cut(PARTICLES_VERT, 'const float DEBRIS_OPACITY', 'return DEBRIS_OPACITY * mass')}}
void main() {
  float atten = 115.0 / uZ, spread = 4.0, maxSize = 64.0, vTidal = 1.0, aDonor = 1.0, vDepth = 0.0;
  vec2 vStreak = vec2(1.0, 0.0);
  vec3 aGas = vec3(0.0, 1.2e-4, 1.0);
  vec4 mvPos = vec4(0.0, 0.0, -uZ, 1.0);
  mat4 projectionMatrix = mat4(1.7);
${block}
  }
  outColor = vec4(vDepth);
}`;
    // From 80 units, where the sprite fits, down to 2 units, where it is clipped.
    const rows = await renderRows(probe, [80, 20, 6, 2].map((z) => ({
      width: 1, output: 0,
      uniforms: { ...one('uZ', z), ...one('uPointSize', 1), ...one('uPixelRatio', 1), uResolution: { type: '2f' as const, value: [960, 540] } },
    })));
    const depths = rows.map((row) => row[0]);
    expect(depths[0]).toBeGreaterThan(0);
    for (const depth of depths) expect(Math.abs(depth / depths[0] - 1)).toBeLessThan(0.01);
  }, 120_000);

  // Reference computed apart from the shader (scipy.constants): B(5000 s) / B(7000) at 550 nm.
  // At a factor of 4 the gas would pass its 7000 K star: it shows as the star, no hotter.
  it.each([[0.9, 0.123], [1.1, 0.355], [4, 1]])('shows torn gas with adiabatic factor %f at its own temperature', async (factor, share) => {
    const probe = PARTICLES_FRAG.replace(/^(flat )?in /gm, 'uniform ').replace(/gl_PointCoord/g, 'vec2(0.5)');
    const centre = `precision highp float;
uniform float uTempK, uShare;
out vec4 outColor;
${cut(PARTICLES_FRAG, 'vec3 blackbodyRGB', 'return pow(vec3(r, g, b)')}}
${STAR_LIGHT_GLSL}
void main() { outColor = vec4(starColour(uTempK, 1.0, 1.0, vec3(uShare)), 1.0); }`;
    const [want] = await renderRows(centre, [{ width: 1, output: 0, uniforms: { ...one('uTempK', Math.min(7000, 5000 * factor)), ...one('uShare', share) } }]);
    const [[r, g, b, a]] = await renderRows(probe, [{
      width: 1, output: 0,
      uniforms: {
        ...one('vAlive', 1), ...one('vTidal', 1), ...one('vDepth', 12), ...one('vTemp', 5000), ...one('vAge', 9),
        ...one('vShift', 1), ...one('uOpacity', 1), ...one('vDonorKelvin', 7000), ...one('vSqueeze', factor),
        vStreak: { type: '2f' as const, value: [1, 0] },
        uResolution: { type: '2f' as const, value: [1, 1] },
      },
    }]);
    [r, g, b].forEach((channel, i) => expect(Math.abs(channel / a - want[i])).toBeLessThanOrEqual(0.01 * want[i] + 1e-4));
  }, 120_000);
});
