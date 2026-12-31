/**
 * @law Debris of a disrupted star is a long, thin, curved stream: every parcel keeps the velocity
 *      the star had at breakup (frozen-in) and then moves only under the gravity of the hole. The
 *      stream grows, part stays bound, part escapes, and each parcel keeps its angular momentum.
 * Source: https://doi.org/10.1093/mnras/stt1270 (Stone, Sari & Loeb 2013: frozen-in debris)
 * Source: https://doi.org/10.1007/s11214-021-00818-7 (Rossi et al. 2021: stream, bound and unbound parts)
 * Source: https://ui.adsabs.harvard.edu/abs/1980A%26A....88...23P (Paczynsky & Wiita 1980: potential)
 *
 * Reference: independent of the engine. SciPy/NumPy, RK4, dt = 0.002, 4000 parcels of a uniform
 * sphere in -GM/(r - rs) around a free hole, mean of 5 random seeds. G = 1, M = 25, rs = 1, m = 0.55, R = 3.2,
 * orbit with pericentre 10 and apocentre 54, released inbound at 0.999 r_t = 11.41.
 * Sample scatter of the reference is below 4%. The engine cuts the sphere into mirrored layers,
 * not random points: the same SciPy integrator started from the engine's release positions gave
 * 10.04, 12.45 and 25.73 for the length (engine integrator: within 3.5%). Hence 15% on length.
 * Parcel collisions exchange angular momentum between neighbours: single parcel within 6%,
 * the stream as a whole within 1%.
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { hole } from './law.fixture.ts';
import { PARTICLE_FLAG_ALIVE } from './particlePool.ts';

const REFERENCE = {
  unbound: 0.162,
  // seconds after breakup: centre line length, chord / length, median distance to the line,
  // escaping fraction (energy in the frame of the hole, which the debris itself also pulls)
  stream: [[2, 9.47, 0.57, 1.02, 0.167], [6, 11.85, 0.825, 0.577, 0.152], [12, 23.97, 0.847, 0.4, 0.104]],
};

type Point = [number, number, number];
const length = (v: Point) => Math.hypot(...v);
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

/** Centre line through 24 groups of parcels ordered by orbital energy. */
function shape(points: Point[]) {
  const trimmed = points.slice(Math.floor(0.02 * points.length), Math.floor(0.98 * points.length));
  const line: Point[] = [], distances: number[] = [];
  for (let g = 0; g < 24; g++) {
    const group = trimmed.slice(Math.floor((g * trimmed.length) / 24), Math.floor(((g + 1) * trimmed.length) / 24));
    line.push([0, 1, 2].map((k) => median(group.map((p) => p[k]))) as Point);
    const mean = [0, 1, 2].map((k) => group.reduce((s, p) => s + p[k], 0) / group.length) as Point;
    const offsets = group.map((p) => sub(p, mean));
    // Principal axis of the group by power iteration.
    let axis: Point = [1, 1, 1];
    for (let i = 0; i < 50; i++) {
      const next: Point = [0, 0, 0];
      for (const o of offsets) {
        const along = o[0] * axis[0] + o[1] * axis[1] + o[2] * axis[2];
        for (let k = 0; k < 3; k++) next[k] += o[k] * along;
      }
      axis = next.map((v) => v / length(next)) as Point;
    }
    for (const o of offsets) {
      const along = o[0] * axis[0] + o[1] * axis[1] + o[2] * axis[2];
      distances.push(length(sub(o, axis.map((v) => v * along) as Point)));
    }
  }
  let arc = 0;
  for (let g = 1; g < line.length; g++) arc += length(sub(line[g], line[g - 1]));
  return { arc, chord: length(sub(line[line.length - 1], line[0])) / arc, width: median(distances) };
}

describe('tidal debris stream', () => {
  it('matches the frozen-in reference in length, shape, energy and angular momentum', () => {
    // c chosen so that the horizon radius 2GM/c² is the reference's rs = 1.
    const engine = new PhysicsEngine({ c: Math.sqrt(50) });
    engine.reset(5);
    const bh = hole(engine, 25, 0, 0);
    engine.addBody({
      ...bh, name: 'star', kind: 'star', mass: 0.55, radius: 3.2,
      posX: 11.408833, velX: -0.602129, velZ: 1.936483,
    });
    engine.initializeState();
    engine.step(engine.config.fixedDt);
    const p = engine.particles;
    const ids = [...Array(p.count).keys()].filter((i) => p.flags[i] & PARTICLE_FLAG_ALIVE);
    expect(engine.bodies.filter((b) => b.active)).toHaveLength(1);

    const relative = (i: number): [Point, Point] => [
      [p.posX[i] - bh.posX, p.posY[i] - bh.posY, p.posZ[i] - bh.posZ],
      [p.velX[i] - bh.velX, p.velY[i] - bh.velY, p.velZ[i] - bh.velZ],
    ];
    const energy = (i: number) => {
      const [r, v] = relative(i);
      return length(v) ** 2 / 2 - (engine.config.G * bh.mass) / (length(r) - bh.radius);
    };
    const momentum = (i: number) => {
      const [r, v] = relative(i);
      return r[2] * v[0] - r[0] * v[2];
    };
    const order = [...ids].sort((a, b) => energy(a) - energy(b));
    const start = new Map(ids.map((i) => [i, momentum(i)]));
    const unbound = ids.filter((i) => energy(i) > 0).length / ids.length;
    expect(Math.abs(unbound - REFERENCE.unbound)).toBeLessThan(0.02);

    let step = 0;
    for (const [seconds, arc, chord, width, escaping] of REFERENCE.stream) {
      for (; step < seconds * 120; step++) engine.step(engine.config.fixedDt);
      // Nothing crosses the horizon on this orbit, so no parcel is lost.
      expect(order.every((i) => p.flags[i] & PARTICLE_FLAG_ALIVE)).toBe(true);
      const found = shape(order.map((i) => relative(i)[0]));
      console.log({ seconds, ...found });
      expect(Math.abs(found.arc / arc - 1)).toBeLessThan(0.15);
      expect(Math.abs(found.chord / chord - 1)).toBeLessThan(0.1);
      expect(Math.abs(found.width / width - 1)).toBeLessThan(0.15);
      const drift = Math.max(...ids.map((i) => Math.abs(momentum(i) / start.get(i)! - 1)));
      expect(drift).toBeLessThan(0.06);
      const total = ids.reduce((s, i) => s + momentum(i), 0) / ids.reduce((s, i) => s + start.get(i)!, 0);
      expect(Math.abs(total - 1)).toBeLessThan(0.01);
      // Part falls back and part flies away, as in the reference.
      expect(Math.abs(ids.filter((i) => energy(i) > 0).length / ids.length - escaping)).toBeLessThan(0.02);
    }
  }, 60_000);
});
