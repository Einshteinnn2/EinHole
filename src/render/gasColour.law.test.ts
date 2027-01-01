/**
 * @law Glowing gas has the colour of a black body at its temperature: heating shifts it from red
 *      toward blue (Planck's law, Wien's displacement).
 * Source: https://doi.org/10.1002/9783527618170 (Rybicki & Lightman 1979, sec. 1.5)
 */
import { describe, expect, it } from 'vitest';
import { renderRows } from './glsl.fixture.ts';
import { PARTICLES_FRAG } from './shaders/particles.glsl.ts';

const one = (value: number) => ({ type: '1f' as const, value: [value] });

describe('gas in a scene without a hole', () => {
  it('turns bluer as it heats, as a black body does', async () => {
    // The whole particle shader, with its varyings fed in and the sprite sampled at its centre.
    const probe = PARTICLES_FRAG.replace(/^(flat )?in /gm, 'uniform ').replace(/gl_PointCoord/g, 'vec2(0.5)');
    const [cold, warm, hot] = await renderRows(probe, [2800, 6000, 11000].map((kelvin) => ({
      width: 1, output: 0,
      uniforms: {
        vAlive: one(1), vWeight: one(1), vEmission: one(1), uOpacity: one(1), vTemp: one(kelvin),
        uResolution: { type: '2f' as const, value: [1, 1] },
      },
    })));
    expect(cold[0]).toBeGreaterThan(cold[2]); // cold gas is red
    expect(warm[2] / warm[0]).toBeGreaterThan(cold[2] / cold[0]);
    expect(hot[2] / hot[0]).toBeGreaterThan(warm[2] / warm[0]);
    expect(hot[2]).toBeGreaterThan(hot[0]); // hot gas is blue
  }, 120_000);
});
