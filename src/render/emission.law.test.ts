/**
 * @law Light comes from matter. The lensing ring of a disk is a second image of the same gas,
 *      between impact parameters 5.02 M and 6.17 M: with no source there is no ring. A body with
 *      no atmosphere only reflects: its edge adds no light of its own.
 * Source: https://arxiv.org/abs/1906.00873 (Gralla, Holz & Wald 2019)
 */
import { describe, expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { GEODESIC_RAYMARCH_FRAG } from './shaders/geodesicRaymarch.glsl.ts';
import { BODY_FRAG } from './shaders/particles.glsl.ts';

/** Traced light on a row of rays from a hole of rs = 1, seen down the axis of its disk from 30 rs. */
async function disk(impacts: number[], height: number) {
  const d = 30;
  const rows = await renderRows(GEODESIC_RAYMARCH_FRAG.replace(/^#version.*\n/, ''), impacts.map((b) => {
    const angle = Math.asin((b * Math.sqrt(1 - 1 / d)) / d);
    return {
      width: 1, output: 0,
      uniforms: {
        uCamPos: { type: '3f' as const, value: [0, d, 0] },
        uCamBasis: { type: 'mat3' as const, value: [1, 0, 0, 0, 0, 1, Math.sin(angle), -Math.cos(angle), 0] },
        uTanHalfFov: { type: '1f' as const, value: [6 / d] },
        uAspect: { type: '1f' as const, value: [1] },
        // One pixel wide: only the height counts, for the size of a traced pixel.
        uResolution: { type: '2f' as const, value: [height, height] },
        uBhCount: { type: '1i' as const, value: [1] },
        'uBhPosRs[0]': { type: '4f' as const, value: [0, 0, 0, 1] },
        'uBhDiskNormalSpin[0]': { type: '4f' as const, value: [0, 1, 0, 1] },
        'uBhDiskParams[0]': { type: '4f' as const, value: [3, 9, 6000, 0] },
        uDiskDensity: { type: '1f' as const, value: [1] },
        uDiskTempScale: { type: '1f' as const, value: [1] },
        uDiskThickness: { type: '4f' as const, value: [0.1, 0.1, 0.1, 0.1] },
      },
    };
  }));
  return rows.map((r) => r[0] + r[1] + r[2]);
}

describe('no light without a source', () => {
  it('images a disk a second time inside the lensing ring', async () => {
    // All in rs = 2 M: the ring's window, the dark gap outside it, and the direct image.
    const inside = Array.from({ length: 40 }, (_, i) => (5.2 + i * 0.025) / 2);
    const gap = [6.4, 6.5, 6.6].map((b) => b / 2);
    const direct = [7.2, 8, 10, 12].map((b) => b / 2);
    const light = await disk([...inside, ...gap, ...direct], 2000);
    const ring = Math.max(...light.slice(0, inside.length));
    const dark = Math.max(...light.slice(inside.length, inside.length + gap.length));
    const seen = Math.max(...light.slice(inside.length + gap.length));
    console.log('lensing ring: peak', ring.toFixed(3), 'gap', dark.toFixed(3), 'direct', seen.toFixed(3));
    // A second image of the same gas: comparable to the direct one, with darkness between them.
    expect(ring).toBeGreaterThan(seen / 2);
    expect(ring).toBeGreaterThan(10 * dark);
  }, 120_000);

  it('keeps the light next to the critical curve on a coarse grid', async () => {
    // Neighbouring pixels of a 500 pixel grid are 0.024 rs apart here. The ring's images pile up
    // in a part of one pixel at b_c = 2.598 rs: its light must survive that. Five rays per pixel
    // cannot get it exactly at every position of the grid, so all positions count: none may lose
    // the ring (one ray per pixel loses all of it at most positions), and together they hold it.
    // Five rays measure 0.38 to 1.20 of the fine integral over the positions; the bounds say that.
    const total = async (height: number, step: number, from: number) => {
      const rays = Array.from({ length: Math.round(0.24 / step) }, (_, i) => from + (i + 0.5) * step);
      return (await disk(rays, height)).reduce((a, b) => a + b, 0) * step;
    };
    const fine = await total(12000, 0.001, 2.48);
    const ratios: number[] = [];
    for (let k = 0; k < 12; k++) ratios.push((await total(500, 0.024, 2.48 + (k / 12 - 0.5) * 0.024)) / fine);
    const mean = ratios.reduce((a, b) => a + b) / ratios.length;
    console.log('coarse grid over fine:', ratios.map((v) => v.toFixed(2)).join(' '), 'mean', mean.toFixed(3));
    expect(Math.abs(mean - 1)).toBeLessThan(0.1);
    expect(Math.min(...ratios)).toBeGreaterThan(0.35);
    expect(Math.max(...ratios)).toBeLessThan(1.3);
  }, 120_000);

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

  it('gives the night side of a planet no light, at its centre or its edge', async () => {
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
    expect(centre.slice(0, 3)).toEqual([0, 0, 0]);
    expect(limb.slice(0, 3)).toEqual([0, 0, 0]);
  }, 120_000);
});
