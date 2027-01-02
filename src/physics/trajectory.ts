import { gravity } from './laws.ts';
import { schwarzschildRadius, type BodyKind, type MassiveBody, type PhysicsConfig } from './types.ts';

export type CandidateBody = { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number; mass: number; kind?: BodyKind };

/**
 * Integrates a candidate new body forward in time alongside existing massive bodies
 * to generate a live 3D trajectory preview without mutating engine state.
 */
export function predictTrajectory(
  bodies: readonly MassiveBody[], config: PhysicsConfig, candidate: CandidateBody, steps: number, dt: number,
): Float32Array {
  const n = bodies.length + 1;
  const px = new Float64Array(n);
  const py = new Float64Array(n);
  const pz = new Float64Array(n);
  const vx = new Float64Array(n);
  const vy = new Float64Array(n);
  const vz = new Float64Array(n);
  const ax = new Float64Array(n);
  const ay = new Float64Array(n);
  const az = new Float64Array(n);
  const m = new Float64Array(n);
  const G = config.G;
  const hole = Array.from({ length: n }, (_, i) => (bodies[i]?.kind ?? candidate.kind) === 'black_hole');
  const rs = Array.from({ length: n }, (_, i) =>
    bodies[i]?.radius ?? schwarzschildRadius(candidate.mass, G, config.c));

  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    px[i] = b.posX;
    py[i] = b.posY;
    pz[i] = b.posZ;
    vx[i] = b.velX;
    vy[i] = b.velY;
    vz[i] = b.velZ;
    m[i] = b.active ? b.mass : 0;
  }

  const ci = bodies.length;
  px[ci] = candidate.posX;
  py[ci] = candidate.posY;
  pz[ci] = candidate.posZ;
  vx[ci] = candidate.velX;
  vy[ci] = candidate.velY;
  vz[ci] = candidate.velZ;
  m[ci] = candidate.mass;

  const eps2 = config.softening * config.softening;
  const halfDt = 0.5 * dt;

  const computeAcc = () => {
    ax.fill(0);
    ay.fill(0);
    az.fill(0);
    for (let i = 0; i < n; i++) {
      if (m[i] <= 0) continue;
      for (let j = i + 1; j < n; j++) {
        if (m[j] <= 0) continue;
        const dx = px[j] - px[i];
        const dy = py[j] - py[i];
        const dz = pz[j] - pz[i];
        const horizon = hole[i] !== hole[j] && config.usePaczynskiWiita ? rs[hole[i] ? i : j] : 0;
        const gInvR3 = gravity(G, horizon, dx * dx + dy * dy + dz * dz, eps2);
        ax[i] += dx * m[j] * gInvR3;
        ay[i] += dy * m[j] * gInvR3;
        az[i] += dz * m[j] * gInvR3;
        ax[j] -= dx * m[i] * gInvR3;
        ay[j] -= dy * m[i] * gInvR3;
        az[j] -= dz * m[i] * gInvR3;
      }
    }
  };

  computeAcc();
  const out = new Float32Array((steps + 1) * 3);
  out[0] = px[ci];
  out[1] = py[ci];
  out[2] = pz[ci];

  // The scene is re-centred after a throw, so the path is drawn relative to
  // the common centre of the holes.
  let comX = 0, comY = 0, comZ = 0;
  if (candidate.kind === 'black_hole' && bodies.some((b) => b.active && b.kind === 'black_hole')) {
    let total = 0;
    for (let i = 0; i < n; i++) {
      if (m[i] <= 0 || (i < ci && bodies[i].kind !== 'black_hole')) continue;
      total += m[i]; comX += m[i] * vx[i]; comY += m[i] * vy[i]; comZ += m[i] * vz[i];
    }
    comX /= total; comY /= total; comZ /= total;
  }

  for (let s = 1; s <= steps; s++) {
    for (let i = 0; i < n; i++) {
      vx[i] += ax[i] * halfDt;
      vy[i] += ay[i] * halfDt;
      vz[i] += az[i] * halfDt;
      px[i] += vx[i] * dt;
      py[i] += vy[i] * dt;
      pz[i] += vz[i] * dt;
    }
    computeAcc();
    for (let i = 0; i < n; i++) {
      vx[i] += ax[i] * halfDt;
      vy[i] += ay[i] * halfDt;
      vz[i] += az[i] * halfDt;
    }
    out[s * 3] = px[ci] - comX * s * dt;
    out[s * 3 + 1] = py[ci] - comY * s * dt;
    out[s * 3 + 2] = pz[ci] - comZ * s * dt;
  }
  return out;
}
