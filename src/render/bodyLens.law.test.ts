/**
 * @law A mass bends the light of every body behind it: a ball behind a hole shows at the lens
 *      images, not where it stands. Two holes in one plane: theta - beta = sum of
 *      theta_E,i^2 / (theta - theta_i) (weak field, deflections add).
 * Source: https://doi.org/10.1086/164140 (Paczynski 1986: the point lens; two lenses in one plane
 *      add their deflections, Schneider & Weiss 1986, A&A 164, 237).
 */
import { describe, expect, it } from 'vitest';
import { renderRows, type Uniforms } from './glsl.fixture.ts';
import { GEODESIC_RAYMARCH_FRAG } from './shaders/geodesicRaymarch.glsl.ts';

const WIDTH = 4096, TAN = 0.016;
const D = 20000, L = 20000, RADIUS = 20; // camera and body from the holes, in rs; body radius

// Edges of the images of the ball, in radians from the line camera - hole.
// One hole: Schwarzschild null orbit u'' + u = 1.5 rs u^2, integrated apart from the engine
// (scipy DOP853, rtol 1e-12, static camera at D, root search on the impact parameter for a ray
// that reaches each edge of the ball at beta = theta_E). The weak-field formula is within 1%.
const ONE_HOLE = { beta: 0.0070711, images: [[-0.004564, -0.00429], [0.011104, 0.011826]] };
// Two holes of rs = 1 at x = +-100: the roots of the two-point lens equation at beta -+ R/(D+L).
const TWO_HOLES = { beta: 0.004, images: [[-0.009949, -0.009654], [0.000689, 0.000878], [0.012759, 0.013277]] };

interface Ball { at: number[]; map: number; radius: number }

function uniforms(holes: number[][], list: Ball[]): Uniforms {
  // The jobs share one program: an empty place must end the list of the next job.
  const balls = [...list, ...Array.from({ length: 2 - list.length }, () => ({ at: [0, 0, 0], map: 0, radius: 0 }))];
  return {
    uCamPos: { type: '3f', value: [0, 0, -D] },
    uCamBasis: { type: 'mat3', value: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    uTanHalfFov: { type: '1f', value: [TAN] },
    uAspect: { type: '1f', value: [1] },
    // One row of a square frame: the pixel angle is the same up and across.
    uResolution: { type: '2f', value: [WIDTH, WIDTH] },
    uLightSpeed: { type: '1f', value: [5] },
    uDopplerStrength: { type: '1f', value: [1] },
    uBhCount: { type: '1i', value: [holes.length] },
    'uBhPosRs[0]': { type: '4f', value: holes.flat() },
    uStarPosRadius: { type: '4f', value: balls.flatMap((b) => [...b.at, b.radius]) },
    uStarAxisStretch: { type: '4f', value: balls.flatMap(() => [0, 0, 0, 1]) },
    uStarVelocityTemp: { type: '4f', value: balls.flatMap(() => [0, 0, 0, 5800]) },
    uStarMap: { type: '1f', value: balls.map((b) => b.map) },
    // A lamp beside the camera lights the planet.
    uLight: { type: '4f', value: [0, 0, -D, 5800] },
    uLightPower: { type: '4f', value: [1, 0, 0, 0] },
  };
}

/** Lit runs of the row as angle pairs. A run under three pixels is an edge crumb. */
function images(row: number[]) {
  const angle = (x: number) => Math.atan(((2 * x) / WIDTH - 1) * TAN);
  const runs: number[][] = [];
  let from = -1;
  for (let x = 0; x <= WIDTH; x++) {
    const lit = x < WIDTH && Math.max(row[4 * x], row[4 * x + 1], row[4 * x + 2]) > 0.02;
    if (lit && from < 0) from = x;
    if (!lit && from >= 0) {
      if (x - from >= 3) runs.push([angle(from), angle(x)]);
      from = -1;
    }
  }
  return runs;
}

const behind = (beta: number, map = 0): Ball => ({ at: [beta * (D + L), 0, L], map, radius: RADIUS });
const aside: Ball = { at: [0, 5000, L], map: 0, radius: RADIUS };
const hole = [0, 0, 0, 1];
const pair = [[-100, 0, 0, 1], [100, 0, 0, 1]];

describe('light of a body behind holes', () => {
  it('shows at the lens images, for a star, a second star, a planet and two holes', async () => {
    const cases = [
      { name: 'one star, one hole', holes: [hole], balls: [behind(ONE_HOLE.beta)], law: ONE_HOLE, tol: 6e-5 },
      { name: 'second star', holes: [hole], balls: [aside, behind(ONE_HOLE.beta)], law: ONE_HOLE, tol: 6e-5 },
      { name: 'planet', holes: [hole], balls: [behind(ONE_HOLE.beta, 1)], law: ONE_HOLE, tol: 6e-5 },
      // Deflections of two holes only add to first order: 2% of the image angle.
      { name: 'star, two holes', holes: pair, balls: [behind(TWO_HOLES.beta)], law: TWO_HOLES, tol: 2e-4 },
    ];
    const rows = await renderRows(GEODESIC_RAYMARCH_FRAG,
      cases.map((c) => ({ uniforms: uniforms(c.holes, c.balls), width: WIDTH, output: 0 })));
    for (const [i, c] of cases.entries()) {
      const seen = images(rows[i]);
      console.log(c.name, seen.map((r) => r.map((a) => a.toFixed(6))));
      expect(seen.length, c.name).toBe(c.law.images.length);
      seen.forEach((run, k) => run.forEach((edge, e) =>
        expect(Math.abs(edge - c.law.images[k][e]), `${c.name}, image ${k}`).toBeLessThan(c.tol)));
    }
  }, 120_000);

  // Only light that passes the hole is bent. From beside the hole half of the path is left, which moves
  // the image by rs / (2 distance) (1.5 rs b^3 / (x^2 + b^2)^(5/2), weighted to the source); from in front still less. Nothing is pushed out of the way.
  it('shows a body in front of the hole or beside it where it stands', async () => {
    const cases = [
      { name: 'behind', z: L, x: 200 },
      { name: 'beside', z: 0, x: 200 },
      { name: 'in front', z: -L / 2, x: 100 },
    ];
    const rows = await renderRows(GEODESIC_RAYMARCH_FRAG, cases.map((c) => ({
      uniforms: uniforms([hole], [{ at: [c.x, 0, c.z], map: 0, radius: RADIUS }]), width: WIDTH, output: 0,
    })));
    const [behindShift, besideShift, frontShift] = cases.map((c, i) => {
      // The image on the side of the body; the weak second image lies on the other side.
      const run = images(rows[i]).filter((r) => r[0] > 0).at(-1)!;
      const seen = (run[0] + run[1]) / 2, stands = Math.atan(c.x / (D + c.z));
      console.log(c.name, 'engine', stands.toFixed(6), 'screen', seen.toFixed(6), 'shift', (seen - stands).toExponential(1));
      return seen - stands;
    });
    expect(behindShift).toBeGreaterThan(1e-3);
    expect(Math.abs(besideShift - 1 / (2 * D))).toBeLessThan(1e-5);
    expect(Math.abs(frontShift)).toBeLessThan(2e-5);
  }, 120_000);
});
