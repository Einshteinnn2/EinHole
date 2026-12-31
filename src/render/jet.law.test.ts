/**
 * @law A relativistic jet: Doppler factor δ = 1 / (γ (1 − β cos θ)); the M87 jet is parabolic,
 *      z ∝ width^1.73, so width ∝ z^0.578; a steady jet brightens as δ^(2+α), α ≥ 0.
 * Source: https://arxiv.org/abs/1110.1793 (Asada & Nakamura 2012: exponent 1.73 ± 0.05)
 * Source: https://doi.org/10.1086/157262 (Blandford & Königl 1979: beaming of a continuous jet)
 */
import { describe, expect, it } from 'vitest';
import { GEODESIC_RAYMARCH_FRAG as SHADER } from './shaders/geodesicRaymarch.glsl.ts';

/** The numbers the shader itself uses, read from its text. */
function read(pattern: RegExp) {
  const found = SHADER.match(pattern);
  if (!found) throw new Error(`shader no longer has: ${pattern}`);
  return found.slice(1).map(Number);
}

describe('jets', () => {
  it('uses the Doppler factor of a 0.9 c flow', () => {
    const [inverseGamma, beta] = read(/float delta = ([\d.]+) \/ \(1\.0 - ([\d.]+) \* dot\(n \* side, -rayDir\)\);/);
    expect(beta).toBe(0.9);
    expect(Math.abs(inverseGamma / Math.sqrt(1 - beta ** 2) - 1)).toBeLessThan(0.001);
  });

  it('widens like the M87 jet', () => {
    const [exponent] = read(/float grow = pow\(az, ([\d.]+)\);/);
    expect(Math.abs(exponent - 1 / 1.73)).toBeLessThan(1 / 1.68 - 1 / 1.73); // the paper's error
  });

  // Known simplification, not the law: δ^1.2 keeps the far jet visible; the law says δ^2 or steeper.
  it('beams weaker than the law, by design', () => {
    expect(read(/float beam = pow\(delta, ([\d.]+)\);/)[0]).toBe(1.2);
  });
});
