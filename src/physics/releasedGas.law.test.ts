/**
 * Released stellar gas cools adiabatically as it expands.
 *
 * Source: https://arxiv.org/abs/0911.5358
 *
 * Kasen & Ramirez-Ruiz 2010: for a γ = 5/3 ideal gas T ∝ ρ^(2/3), and in
 * homologous expansion by ζ the volume grows as ζ³, so T/T0 = ζ⁻².
 */
import { expect, it } from 'vitest';
import { ReleasedGas } from '../render/releasedGas.ts';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL, ParticlePool } from './particlePool.ts';

it('a cloud expanded evenly by ζ keeps T/T0 = (ρ/ρ0)^(2/3)', () => {
  const radius = 0.3;
  for (const zeta of [1, 1.5, 2, 4]) {
    const p = new ParticlePool(64);
    // Mirrored pairs on three shells, away from the origin.
    for (let i = 0; i < 32; i++) {
      const s = i % 2 ? -1 : 1, k = Math.floor(i / 2);
      const u = [Math.cos(k), Math.sin(k), Math.cos(3 * k)].map((v) => (s * v * (1 + (k % 3))) / 6);
      p.setParticle(i, 5 + zeta * radius * u[0], zeta * radius * u[1], -2 + zeta * radius * u[2], 0, 0, 0,
        6000, 1e-3, PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL);
      p.release.set([u[0], u[1], u[2], radius], 4 * i);
    }
    const gas = new ReleasedGas();
    const cloud = gas.measure(p)!;
    const density = zeta ** -3;
    expect(cloud.heat).toBeCloseTo(density ** (2 / 3), 3);
    expect(gas.heat(0)).toBe(cloud.heat);
  }
});
