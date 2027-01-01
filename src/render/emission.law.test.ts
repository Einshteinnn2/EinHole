/**
 * @law Light comes from matter. The photon and lensing rings of a hole are images of the emitting
 *      gas and sky, their brightness set by what they image: with no source there is no ring.
 *      A jet carries gas from the disk: no gas, no jet. A body hides what lies behind it, and its
 *      edge adds no light of its own.
 * Source: https://arxiv.org/abs/1906.00873 (Gralla, Holz & Wald 2019)
 */
import { describe, expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { jetPower } from './jetPower.ts';
import pipeline from './pipeline.ts?raw';
import { GEODESIC_RAYMARCH_FRAG } from './shaders/geodesicRaymarch.glsl.ts';
import { BODY_FRAG } from './shaders/particles.glsl.ts';

describe('no light without a source', () => {
  it('draws nothing around a hole with no gas and a dark sky', async () => {
    const d = 15; // in rs
    // One row of rays from the shadow to well outside it, across the critical curve at 2.598 rs.
    const rows = await renderRows(GEODESIC_RAYMARCH_FRAG.replace(/^#version.*\n/, ''), [{
      width: 1024, output: 0,
      uniforms: {
        uCamPos: { type: '3f', value: [0, 0, -d] },
        uCamBasis: { type: 'mat3', value: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        uTanHalfFov: { type: '1f', value: [6 / d] },
        uAspect: { type: '1f', value: [1] },
        uResolution: { type: '2f', value: [1024, 1024] },
        uBhCount: { type: '1i', value: [1] },
        'uBhPosRs[0]': { type: '4f', value: [0, 0, 0, 1] },
        'uBhDiskNormalSpin[0]': { type: '4f', value: [0, 1, 0, 1] },
        // No disk: its inner and outer radius are zero. The density slider stays up.
        'uBhDiskParams[0]': { type: '4f', value: [0, 0, 6000, 0] },
        uDiskDensity: { type: '1f', value: [1] },
        uDiskTempScale: { type: '1f', value: [1] },
      },
    }]);
    let brightest = 0;
    rows[0].forEach((v, i) => { if (i % 4 < 3) brightest = Math.max(brightest, v); });
    expect(brightest).toBe(0);
  }, 120_000);

  it('feeds the jets only from gas that is there', () => {
    expect(jetPower(0.1, 1, 0, 0)).toBe(0);
    expect(jetPower(0.1, 1, 0.5, 0)).toBeCloseTo(jetPower(0.1, 1, 1, 0) / 2);
  });

  it('gives a planet no light at its edge beyond what falls on it', async () => {
    // The shader's own text, its inputs set by hand: the night side, seen centre-on and at the limb.
    const probe = BODY_FRAG.replace(/^#version.*\n|\/\/ GLSL.*\n/, '').replace(/^in (vec3|float) /gm, 'uniform $1 ');
    const night = (normal: number[]) => ({
      width: 1, output: 0,
      uniforms: {
        uResolution: { type: '2f' as const, value: [1, 1] },
        uCamPos: { type: '3f' as const, value: [0, 0, 20] },
        vWorldPos: { type: '3f' as const, value: [0, 0, 10] }, // the light is at the origin, behind it
        vNormalWorld: { type: '3f' as const, value: normal },
        // An unbound texture reads alpha 1: a negative distance passes the occlusion test.
        vCamDist: { type: '1f' as const, value: [-1] },
        uTempK: { type: '1f' as const, value: [4000] },
      },
    });
    const [centre, limb] = await renderRows(probe, [night([0, 0, 1]), night([1, 0, 0])]);
    expect(centre[3]).toBe(1);
    expect(limb.slice(0, 3)).toEqual(centre.slice(0, 3));
  }, 120_000);

  it('hides parcels behind a body', () => {
    const particles = pipeline.match(/this\.particleMaterial = [\s\S]*?blending:/)?.[0];
    expect(particles).toContain('depthTest: true');
    expect(particles).toContain('depthWrite: false');
  });
});
