/** The push of the impulse tool on the gas parcels. Returns how many it moved. */
import { norm } from './types.ts';
import type { ImpulseParams } from './types.ts';
import { PARTICLE_FLAG_ALIVE, type ParticlePool } from './particlePool.ts';

export function pushGas(p: ParticlePool, params: ImpulseParams): number {
  const count = p.count;
  const r2Max = params.radius * params.radius;
  const invR = 1 / Math.max(params.radius, 1e-4);
  let affected = 0;

  const dirLen = norm(params.dirX ?? 0, params.dirY ?? 0, params.dirZ ?? 0) || 1;
  const dxNorm = (params.dirX ?? 0) / dirLen;
  const dyNorm = (params.dirY ?? 0) / dirLen;
  const dzNorm = (params.dirZ ?? 0) / dirLen;

  const axLen = norm(params.axisX ?? 0, params.axisY ?? 1, params.axisZ ?? 0) || 1;
  const axX = (params.axisX ?? 0) / axLen;
  const axY = (params.axisY ?? 1) / axLen;
  const axZ = (params.axisZ ?? 0) / axLen;

  for (let i = 0; i < count; i++) {
    if ((p.flags[i] & PARTICLE_FLAG_ALIVE) === 0) continue;
    const dx = p.posX[i] - params.x;
    const dy = p.posY[i] - params.y;
    const dz = p.posZ[i] - params.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= r2Max || d2 < 1e-8) continue;

    const d = Math.sqrt(d2);
    const falloff = 1 - d * invR;
    const mag = params.strength * falloff * falloff;

    if (params.mode === 'directional') {
      p.velX[i] += dxNorm * mag;
      p.velY[i] += dyNorm * mag;
      p.velZ[i] += dzNorm * mag;
    } else if (params.mode === 'attract' || params.mode === 'repel') {
      const s = params.mode === 'repel' ? 1 : -1;
      const invD = 1 / d;
      p.velX[i] += dx * invD * s * mag;
      p.velY[i] += dy * invD * s * mag;
      p.velZ[i] += dz * invD * s * mag;
    } else if (params.mode === 'swirl') {
      const tx = axY * dz - axZ * dy;
      const ty = axZ * dx - axX * dz;
      const tz = axX * dy - axY * dx;
      const tLen = norm(tx, ty, tz) || 1;
      p.velX[i] += (tx / tLen) * mag;
      p.velY[i] += (ty / tLen) * mag;
      p.velZ[i] += (tz / tLen) * mag;
    }
    affected++;
  }
  return affected;
}
