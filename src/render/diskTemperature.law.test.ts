/**
 * @law Thin disk around a non-spinning hole: flux F(r) of Page & Thorne, zero torque at r = 6 M,
 *      temperature T = F^(1/4). The engine uses a plain power law: a known gap, pinned here.
 * Source: https://doi.org/10.1086/152990 (Page & Thorne 1974)
 */
import { describe, expect, it } from 'vitest';
import { GEODESIC_RAYMARCH_FRAG as SHADER } from './shaders/geodesicRaymarch.glsl.ts';

/** Closed form of the Page-Thorne flux for zero spin (Luminet 1979), r in units of M. */
function temperature(rs: number) {
  const r = 2 * rs, s = Math.sqrt, a = s(3) / 2;
  const bracket = s(r) - s(6) + a * Math.log(((s(r) + s(3)) * (s(6) - s(3))) / ((s(r) - s(3)) * (s(6) + s(3))));
  return (bracket / ((r - 3) * r ** 2.5)) ** 0.25;
}

describe('disk temperature', () => {
  it('falls faster than Page-Thorne between 5 and 10 rs', () => {
    const found = SHADER.match(/float heat = pow\(q, ([\d.]+)\)/);
    if (!found) throw new Error('shader no longer sets the disk temperature as a power of r');
    const engine = 2 ** -Number(found[1]); // T(10 rs) / T(5 rs), q = inner edge / r
    const law = temperature(10) / temperature(5);
    console.log('disk temperature T(10rs)/T(5rs): Page-Thorne', law.toFixed(3), 'engine', engine.toFixed(3));
    expect(Math.abs(law - 0.77)).toBeLessThan(0.005);
    expect(Math.abs(engine / law - 0.85)).toBeLessThan(0.01); // 15% too cold outside, relative to inside
  });
});
