/**
 * @law Tidal tails: a disk that spins with the passage (prograde) throws long tails,
 *      a disk that spins against it (retrograde) does not.
 * Source: https://doi.org/10.1086/151823 (Toomre & Toomre 1972, restricted three-body)
 * Source: https://arxiv.org/abs/1009.3927 (D'Onghia et al. 2010, co-planar test-particle disks)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { createSeededRng } from './rng.ts';

const G = 1, C = 5, PERICENTRE = 36, FAR = 150, MASS = [16, 8], R0 = [24, 17], N = 1000;
const M = MASS[0] + MASS[1];
const RS = MASS.map((m) => (2 * G * m) / C ** 2);
const N_A = Math.floor(N * 0.6);
const owner = (i: number) => (i < N_A ? 0 : 1);

/** Two holes on a parabola, each with a flat disk of massless parcels. */
function initialState(sense: 1 | -1) {
  const f = -Math.acos((2 * PERICENTRE) / FAR - 1), v = Math.sqrt((G * M) / (2 * PERICENTRE));
  const radial = v * Math.sin(f), around = v * (1 + Math.cos(f));
  const holes = [-MASS[1] / M, MASS[0] / M].map((w) => [w * FAR, 0, 0, w * radial, 0, -w * around]);
  const rng = createSeededRng(7);
  const gas = Array.from({ length: N }, (_, i) => {
    const k = owner(i), inner = 8 * RS[k];
    const r = Math.sqrt(inner ** 2 + rng() * (R0[k] ** 2 - inner ** 2)), th = 2 * Math.PI * rng();
    const s = (sense * Math.sqrt(G * MASS[k] * r)) / (r - RS[k]); // Paczynski-Wiita circular speed
    const [x, , z, vx, , vz] = holes[k];
    return [x + r * Math.cos(th), 0, z + r * Math.sin(th), vx - s * Math.sin(th), 0, vz + s * Math.cos(th)];
  });
  // Parabolic time from the start to pericentre, plus the time the tails need to grow.
  const D = Math.tan(-f / 2);
  const end = Math.sqrt((2 * PERICENTRE ** 3) / (G * M)) * (D + D ** 3 / 3) + 250;
  return { holes, gas, end };
}

/** Outer edge of each disk (99th percentile distance from its own hole), in disk radii. */
function reach(holes: number[][], gas: (number[] | null)[]) {
  return [0, 1].map((k) => {
    const d = gas
      .flatMap((q, i) => (q && owner(i) === k ? [Math.hypot(q[0] - holes[k][0], q[1] - holes[k][1], q[2] - holes[k][2])] : []))
      .sort((a, b) => a - b);
    return d[Math.floor(0.99 * (d.length - 1))] / R0[k];
  });
}

/** Independent restricted three-body integrator: no engine code, its own forces and time step. */
function reference(sense: 1 | -1) {
  const { holes, gas, end } = initialState(sense);
  const alive: (number[] | null)[] = gas;
  const dt = 0.02, steps = Math.round(end / dt);
  const pull = (q: number[]) => {
    const a = [0, 0, 0];
    for (let j = 0; j < 2; j++) {
      const d = [holes[j][0] - q[0], holes[j][1] - q[1], holes[j][2] - q[2]];
      const r = Math.hypot(d[0], d[1], d[2]);
      const kernel = G / (r * Math.max(r - RS[j], 0.05 * RS[j]) ** 2);
      for (let c = 0; c < 3; c++) a[c] += MASS[j] * kernel * d[c];
    }
    return a;
  };
  const kickHoles = () => {
    const d = [0, 1, 2].map((c) => holes[1][c] - holes[0][c]);
    const g = (G * dt) / 2 / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2 + 0.05 ** 2) ** 1.5;
    for (let c = 0; c < 3; c++) {
      holes[0][3 + c] += MASS[1] * g * d[c];
      holes[1][3 + c] -= MASS[0] * g * d[c];
    }
  };
  const acc = gas.map(pull);
  for (let step = 0; step < steps; step++) {
    kickHoles();
    for (const h of holes) for (let c = 0; c < 3; c++) h[c] += dt * h[3 + c];
    for (let i = 0; i < N; i++) {
      const q = alive[i];
      if (!q) continue;
      for (let c = 0; c < 3; c++) q[c] += dt * (q[3 + c] += (acc[i][c] * dt) / 2);
      acc[i] = pull(q);
      for (let c = 0; c < 3; c++) q[3 + c] += (acc[i][c] * dt) / 2;
      if (holes.some((h, j) => Math.hypot(q[0] - h[0], q[1] - h[1], q[2] - h[2]) <= 2 * RS[j])) alive[i] = null;
    }
    kickHoles();
  }
  return reach(holes, alive);
}

function simulated(sense: 1 | -1) {
  const { holes, gas, end } = initialState(sense);
  const engine = new PhysicsEngine();
  engine.reset(303);
  const bodies = holes.map(([posX, posY, posZ, velX, velY, velZ], k) => engine.addBody({
    name: `h${k}`, kind: 'black_hole', mass: MASS[k], radius: RS[k], posX, posY, posZ, velX, velY, velZ,
    colorTemp: 6000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 2.6, diskOuterMul: 9, spin: 0.8,
  })!);
  const p = engine.particles;
  gas.forEach(([x, y, z, vx, vy, vz], i) => { p.setParticle(i, x, y, z, vx, vy, vz, 6000, 0); });
  engine.initializeState();
  const dt = engine.config.fixedDt;
  for (let step = Math.round(end / dt); step > 0; step--) engine.step(dt);
  return reach(
    bodies.map((b) => [b.posX, b.posY, b.posZ]),
    gas.map((_, i) => (p.flags[i] & 1 ? [p.posX[i], p.posY[i], p.posZ[i]] : null)),
  );
}

describe('tidal tails', () => {
  it.each([
    ['prograde', -1],
    ['retrograde', 1],
  ] as const)('%s disks reach as far as the independent reference says (5%%)', (name, sense) => {
    const expected = reference(sense), actual = simulated(sense);
    console.log(name, 'reach in disk radii: reference', expected.map((x) => x.toFixed(2)), 'engine', actual.map((x) => x.toFixed(2)));
    for (const k of [0, 1]) {
      expect(Math.abs(actual[k] / expected[k] - 1)).toBeLessThan(0.05);
      if (sense === -1) expect(actual[k]).toBeGreaterThan(4);
      else expect(actual[k]).toBeLessThan(2);
    }
  }, 120_000);
});
