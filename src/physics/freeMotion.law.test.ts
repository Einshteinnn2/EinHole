/**
 * @law A body or parcel of gas follows only the pull on it: no set path, no nudge.
 *      Holes pull stars and gas by Paczynski-Wiita, G M / (r - rs)^2; like bodies by Newton.
 * Source: https://arxiv.org/abs/0904.0913 (Abramowicz 2009, The Paczynski-Wiita potential)
 *
 * The expected positions are not from the engine: SciPy 1.x `solve_ivp`, DOP853, rtol 1e-12,
 * of the same start under those two laws (Radau agrees to 5e-10). Every path stays outside
 * 3 rs, where the engine holds the force constant. Viscosity is 0: it is a gas force that
 * this reference does not have.
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { DEFAULT_PARTICLE_COUNT } from './types.ts';

type Vec = [number, number, number];
const BODIES = [
  { kind: 'black_hole', mass: 25, pos: [0, 0, 0], vel: [0, 0, 0] },
  { kind: 'star', mass: 2, pos: [30, 0, 0], vel: [0, 0, 0.75] },
  { kind: 'star', mass: 1, pos: [-45, 0, 0], vel: [0, 0.3, -0.6] },
] as const;
const GAS: [Vec, Vec][] = [
  [[0, 0, 18], [-1.25, 0, 0]], [[0, 16, 0], [1.1, 0, 0.4]],
  [[-20, 0, -20], [-0.6, 0.2, 0.6]], [[25, 25, 0], [-0.5, 0.5, 0]],
];
/** Bodies, then parcels, after 10 and 20 seconds. */
const EXPECTED: [number, Vec[]][] = [
  [10, [[0.101, 0.001, 0.01], [28.39, 0, 7.364], [-44.307, 2.985, -5.969],
    [-11.32, 0.001, 13.221], [9.468, 9.539, 3.418], [-24.619, 1.958, -12.807], [19.279, 29.018, 0.011]]],
  [20, [[0.41, 0.005, 0.082], [23.488, 0.001, 13.847], [-42.237, 5.878, -11.75],
    [-15.823, 0.007, 0.934], [4.2, -6.234, 1.457], [-26.11, 3.664, -3.855], [12.319, 30.882, 0.065]]],
];

describe('motion from forces alone', () => {
  it.each([GAS.length, DEFAULT_PARTICLE_COUNT])(
    'takes thrown stars and %i parcels of gas along the path gravity and inertia give', (gas) => {
    const engine = new PhysicsEngine({ enableGravitationalWaves: true }), p = engine.particles;
    const add = ({ kind, mass, pos, vel }: (typeof BODIES)[number]) => engine.addBody({
      name: kind, kind, mass, radius: 1, posX: pos[0], posY: pos[1], posZ: pos[2],
      velX: vel[0], velY: vel[1], velZ: vel[2], colorTemp: 6000,
      diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 3, diskOuterMul: 8, spin: 0,
    })!;
    // The scene is running with its hole; then the user throws two stars and gas into it.
    const hole = add(BODIES[0]);
    engine.syncBlackHoleRadii();
    engine.initializeState();
    for (let i = 0; i < 120; i++) engine.step(engine.config.fixedDt);
    const bodies = [hole, add(BODIES[1]), add(BODIES[2])];
    GAS.forEach(([pos, vel], i) => p.setParticle(i, ...pos, ...vel, 3500, 1e-9));
    // Weightless ballast far out, as many parcels as the default scene: the engine then
    // moves gas in its sparse large-scene steps.
    for (let i = GAS.length; i < gas; i++) {
      const a = (2 * Math.PI * i) / gas, r = 200, v = Math.sqrt(25 / r);
      p.setParticle(i, r * Math.cos(a), 0, r * Math.sin(a), -v * Math.sin(a), 0, v * Math.cos(a), 3500, 1e-12);
    }
    engine.initializeState();
    let steps = 0;
    for (const [seconds, expected] of EXPECTED) {
      for (; steps < seconds / engine.config.fixedDt; steps++) engine.step(engine.config.fixedDt);
      engine.flushBulkDrift();
      const got = [
        ...bodies.map((b) => [b.posX, b.posY, b.posZ]),
        ...GAS.map((_, i) => [p.posX[i], p.posY[i], p.posZ[i]]),
      ];
      got.forEach((at, i) => {
        const off = Math.hypot(at[0] - expected[i][0], at[1] - expected[i][1], at[2] - expected[i][2]);
        expect(off, `object ${i} after ${seconds} s is ${off} units off its path`).toBeLessThan(0.005);
      });
    }
  }, 60_000);
});
