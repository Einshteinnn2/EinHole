import { describe, expect, it } from 'vitest';
import { GasGravity } from './gasGravity.ts';
import { ParticlePool } from './particlePool.ts';

describe('mutual gas gravity', () => {
  it('solves a softened unequal pair and clears recycled slots without touching the engine field', () => {
    const p = new ParticlePool(3);
    p.setParticle(0, -1, 0, 0, 0, 0, 0, 5000, 2);
    p.setParticle(1, 2, 0, 0, 0, 0, 0, 5000, 5);
    p.setParticle(2, 1, 1, 1, 0, 0, 0, 5000, 100);
    p.kill(2);
    p.accX[0] = 42;
    const field = new GasGravity(p.capacity);
    field.compute(p, 3, 4);
    expect(field.ax[0]).toBeCloseTo(45 / 125, 6);
    expect(field.ax[1]).toBeCloseTo(-18 / 125, 6);
    expect(field.ax[2]).toBe(0);
    expect(p.accX[0]).toBe(42);
    p.kill(1);
    field.compute(p, 3, 4);
    expect([...field.ax]).toEqual([0, 0, 0]);
  });

  it('tracks direct 3D accelerations and balances total force on two irregular clumps', () => {
    const n = 1600;
    const p = new ParticlePool(n);
    let seed = 824;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < n; ++i) {
      const x = (i % 2 ? 1.5 : -1.5) + random() * 1.4 - 0.7;
      const y = random() - 0.5;
      const z = (random() - 0.5) * (i % 2 ? 0.15 : 1.8);
      p.setParticle(i, x, y, z, 0, 0, 0, 4000, (0.5 + random()) / n);
    }

    const field = new GasGravity(n);
    const epsilon = 0.05;
    field.compute(p, 1, epsilon);
    let error = 0, reference = 0, fx = 0, fy = 0, fz = 0, leftForce = 0;
    for (let i = 0; i < n; ++i) {
      let x = 0, y = 0, z = 0;
      for (let j = 0; j < n; ++j) {
        if (i === j) continue;
        const dx = p.posX[j] - p.posX[i], dy = p.posY[j] - p.posY[i], dz = p.posZ[j] - p.posZ[i];
        const k = p.mass[j] / (dx * dx + dy * dy + dz * dz + epsilon * epsilon) ** 1.5;
        x += k * dx; y += k * dy; z += k * dz;
      }
      reference += x * x + y * y + z * z;
      error += (x - field.ax[i]) ** 2 + (y - field.ay[i]) ** 2 + (z - field.az[i]) ** 2;
      fx += p.mass[i] * field.ax[i];
      fy += p.mass[i] * field.ay[i];
      fz += p.mass[i] * field.az[i];
      if (i % 2 === 0) leftForce += p.mass[i] * field.ax[i];
    }
    expect(Math.sqrt(error / reference)).toBeLessThan(0.1);
    expect(Math.hypot(fx, fy, fz)).toBeLessThan(1e-7);
    expect(leftForce).toBeGreaterThan(0);
  });

  it('handles a full pool of coincident parcels without quadratic pair expansion', () => {
    const p = new ParticlePool(50000);
    for (let i = 0; i < p.capacity; ++i) p.setParticle(i, 1, 2, 3, 0, 0, 0, 0, 1);
    const field = new GasGravity(p.capacity);
    field.compute(p, 1, 0);
    expect(field.ax.every(x => x === 0)).toBe(true);
    expect(field.ay.every(y => y === 0)).toBe(true);
    expect(field.az.every(z => z === 0)).toBe(true);
  });
});
