import { PhysicsEngine, createSeededRng } from '../physics/engine.ts';
import { PARTICLE_FLAG_ALIVE } from '../physics/particlePool.ts';
import { circularOrbitalSpeed } from '../physics/types.ts';

export type ScenePresetId = 'gargantua' | 'binary' | 'tidal_collision';

export interface ScenePresetInfo {
  id: ScenePresetId;
  title: string;
  subtitle: string;
  defaultCameraPos: [number, number, number];
  defaultCameraTarget: [number, number, number];
}

export const SCENE_PRESETS: readonly ScenePresetInfo[] = [
  {
    id: 'gargantua',
    title: 'Gargantua Lab',
    subtitle: 'Одиночная сверхмассивная ЧД, релятивистский диск и звезда у предела Роша',
    defaultCameraPos: [0, 8.5, 34],
    defaultCameraTarget: [0, 0, 0],
  },
  {
    id: 'binary',
    title: 'Binary Singularity',
    subtitle: 'Двойная орбитальная система ЧД с циркумбинарным диском и перетеканием',
    defaultCameraPos: [0, 18, 44],
    defaultCameraTarget: [0, 0, 0],
  },
  {
    id: 'tidal_collision',
    title: 'Tidal Collision',
    subtitle: 'Гравитационное сближение двух скоплений с формированием приливных хвостов',
    defaultCameraPos: [0, 26, 56],
    defaultCameraTarget: [0, 0, 0],
  },
];

function gaussianRand(rng: () => number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function buildBasis(nx: number, ny: number, nz: number): {
  t1x: number; t1y: number; t1z: number;
  t2x: number; t2y: number; t2z: number;
} {
  const nLen = Math.hypot(nx, ny, nz) || 1;
  const x = nx / nLen;
  const y = ny / nLen;
  const z = nz / nLen;
  const ux = Math.abs(y) < 0.9 ? 0 : 1;
  const uy = Math.abs(y) < 0.9 ? 1 : 0;
  const uz = 0;

  let t1x = uy * z - uz * y;
  let t1y = uz * x - ux * z;
  let t1z = ux * y - uy * x;
  const t1Len = Math.hypot(t1x, t1y, t1z) || 1;
  t1x /= t1Len;
  t1y /= t1Len;
  t1z /= t1Len;

  const t2x = y * t1z - z * t1y;
  const t2y = z * t1x - x * t1z;
  const t2z = x * t1y - y * t1x;
  return { t1x, t1y, t1z, t2x, t2y, t2z };
}

function populateDiskParticles(
  engine: PhysicsEngine,
  startIdx: number,
  count: number,
  center: { x: number; y: number; z: number; vx: number; vy: number; vz: number; mass: number; isBH: boolean },
  normal: [number, number, number],
  rMin: number,
  rMax: number,
  thickness: number,
  spinDir: number,
  rng: () => number,
  baseTemp: number = 6500
): void {
  const { t1x, t1y, t1z, t2x, t2y, t2z } = buildBasis(normal[0], normal[1], normal[2]);
  const nLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const nx = normal[0] / nLen;
  const ny = normal[1] / nLen;
  const nz = normal[2] / nLen;

  const G = engine.config.G;
  const c = engine.config.c;
  const usePW = engine.config.usePaczynskiWiita;

  for (let k = 0; k < count; k++) {
    const idx = startIdx + k;
    if (idx >= engine.particles.capacity) break;

    // Power-law radial density profile (denser toward inner disk)
    const u = rng();
    const r = rMin + (rMax - rMin) * Math.pow(u, 1.45);
    const angle = rng() * Math.PI * 2;

    // Mild logarithmic spiral arm clustering
    const spiralShift = Math.sin(2 * angle - 3.2 * Math.log(r / rMin + 1)) * 0.12;
    const hScale = thickness * (0.35 + 0.65 * ((r - rMin) / (rMax - rMin)));
    const h = gaussianRand(rng) * hScale;

    const ca = Math.cos(angle + spiralShift);
    const sa = Math.sin(angle + spiralShift);

    const rx = (ca * t1x + sa * t2x) * r + nx * h;
    const ry = (ca * t1y + sa * t2y) * r + ny * h;
    const rz = (ca * t1z + sa * t2z) * r + nz * h;

    const speed = circularOrbitalSpeed(center.mass, r, G, c, usePW, center.isBH);
    const tx = (-sa * t1x + ca * t2x) * spinDir;
    const ty = (-sa * t1y + ca * t2y) * spinDir;
    const tz = (-sa * t1z + ca * t2z) * spinDir;

    const jitter = 0.985 + rng() * 0.03;
    const vx = center.vx + tx * speed * jitter;
    const vy = center.vy + ty * speed * jitter;
    const vz = center.vz + tz * speed * jitter;

    const radialFactor = Math.pow(rMin / r, 0.75);
    const temp = Math.min(20000, Math.max(2600, baseTemp * (0.55 + 1.65 * radialFactor)));

    engine.particles.setParticle(
      idx,
      center.x + rx,
      center.y + ry,
      center.z + rz,
      vx,
      vy,
      vz,
      temp,
      1e-4,
      PARTICLE_FLAG_ALIVE
    );
  }
}

export function loadScenePreset(
  engine: PhysicsEngine,
  presetId: ScenePresetId,
  particleCount: number = 25_000
): ScenePresetInfo {
  const clampedCount = Math.max(2000, Math.min(50_000, Math.floor(particleCount)));
  engine.targetParticleCount = clampedCount;

  if (presetId === 'gargantua') {
    engine.reset(101);
    const rng = createSeededRng(101);

    const mBH = 25.0;
    const mStar = 0.55;
    const totalM = mBH + mStar;

    // Elliptical star orbit: apoapsis r_a = 23, periapsis r_p = 7.4 (just grazing Roche limit ~7.2)
    const rApo = 23.0;
    const rPeri = 7.4;
    const a = 0.5 * (rApo + rPeri);
    const vApoRel = Math.sqrt(engine.config.G * totalM * (2 / rApo - 1 / a));

    // Place in barycentric frame so total momentum = 0
    const bhX = -(mStar / totalM) * rApo;
    const starX = (mBH / totalM) * rApo;
    const bhVz = -(mStar / totalM) * vApoRel;
    const starVz = (mBH / totalM) * vApoRel;

    const bh = engine.addBody({
      name: 'Gargantua A*',
      kind: 'black_hole',
      mass: mBH,
      radius: 2.0,
      posX: bhX,
      posY: 0,
      posZ: 0,
      velX: 0,
      velY: 0,
      velZ: bhVz,
      colorTemp: 7200,
      diskNormalX: 0.06,
      diskNormalY: 0.997,
      diskNormalZ: 0.04,
      diskInnerMul: 2.6,
      diskOuterMul: 13.5,
      spin: 0.88,
    })!;

    engine.addBody({
      name: 'Helios-9 (Roche Star)',
      kind: 'star',
      mass: mStar,
      radius: 0.85,
      posX: starX,
      posY: 1.4,
      posZ: 0,
      velX: 0,
      velY: -0.05,
      velZ: starVz,
      colorTemp: 7600,
      diskNormalX: 0,
      diskNormalY: 1,
      diskNormalZ: 0,
      diskInnerMul: 0,
      diskOuterMul: 0,
      spin: 0,
    });

    populateDiskParticles(
      engine,
      0,
      clampedCount,
      { x: bh.posX, y: bh.posY, z: bh.posZ, vx: bh.velX, vy: bh.velY, vz: bh.velZ, mass: bh.mass, isBH: true },
      [bh.diskNormalX, bh.diskNormalY, bh.diskNormalZ],
      bh.radius * 3.15, // Just outside r_ISCO = 3 R_s
      bh.radius * 15.5,
      0.55,
      1,
      rng,
      7000
    );

    engine.initializeState();
    return SCENE_PRESETS[0];
  }

  if (presetId === 'binary') {
    engine.reset(202);
    const rng = createSeededRng(202);

    const m1 = 18.0;
    const m2 = 12.0;
    const M = m1 + m2;
    const d = 18.0;
    const eps = engine.config.softening;
    const vRel = Math.sqrt((engine.config.G * M * d * d) / Math.pow(d * d + eps * eps, 1.5));

    const r1 = (m2 / M) * d;
    const r2 = (m1 / M) * d;
    const v1 = (m2 / M) * vRel;
    const v2 = (m1 / M) * vRel;

    const bh1 = engine.addBody({
      name: 'Singularity Alpha',
      kind: 'black_hole',
      mass: m1,
      radius: 1.44,
      posX: -r1,
      posY: 0,
      posZ: 0,
      velX: 0,
      velY: 0,
      velZ: -v1,
      colorTemp: 7600,
      diskNormalX: 0.0,
      diskNormalY: 1.0,
      diskNormalZ: 0.04,
      diskInnerMul: 2.6,
      diskOuterMul: 6.2,
      spin: 0.85,
    })!;

    const bh2 = engine.addBody({
      name: 'Singularity Beta',
      kind: 'black_hole',
      mass: m2,
      radius: 0.96,
      posX: r2,
      posY: 0,
      posZ: 0,
      velX: 0,
      velY: 0,
      velZ: v2,
      colorTemp: 6200,
      diskNormalX: 0.0,
      diskNormalY: 1.0,
      diskNormalZ: -0.05,
      diskInnerMul: 2.6,
      diskOuterMul: 6.5,
      spin: 0.8,
    })!;

    // 70% circumbinary disk, 18% mini-disk around BH1, 12% mini-disk around BH2
    const circCount = Math.floor(clampedCount * 0.70);
    const mini1Count = Math.floor(clampedCount * 0.18);
    const mini2Count = clampedCount - circCount - mini1Count;

    populateDiskParticles(
      engine,
      0,
      circCount,
      { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: M, isBH: false },
      [0, 1, 0],
      18.5,
      40.0,
      0.85,
      1,
      rng,
      6000
    );

    populateDiskParticles(
      engine,
      circCount,
      mini1Count,
      { x: bh1.posX, y: bh1.posY, z: bh1.posZ, vx: bh1.velX, vy: bh1.velY, vz: bh1.velZ, mass: bh1.mass, isBH: true },
      [bh1.diskNormalX, bh1.diskNormalY, bh1.diskNormalZ],
      bh1.radius * 3.2,
      bh1.radius * 5.8,
      0.32,
      1,
      rng,
      8200
    );

    populateDiskParticles(
      engine,
      circCount + mini1Count,
      mini2Count,
      { x: bh2.posX, y: bh2.posY, z: bh2.posZ, vx: bh2.velX, vy: bh2.velY, vz: bh2.velZ, mass: bh2.mass, isBH: true },
      [bh2.diskNormalX, bh2.diskNormalY, bh2.diskNormalZ],
      bh2.radius * 3.2,
      bh2.radius * 5.8,
      0.28,
      1,
      rng,
      6800
    );

    engine.initializeState();
    return SCENE_PRESETS[1];
  }

  // 'tidal_collision'
  engine.reset(303);
  const rng = createSeededRng(303);

  const mA = 16.0;
  const mB = 11.0;
  const M = mA + mB;

  // Grazing hyperbolic/parabolic close-approach encounter
  const sepX = 34.0;
  const impactZ = 15.5;
  const r0 = Math.hypot(sepX, impactZ);
  // Slightly below escape speed for dramatic capture + tidal tail formation
  const vApproach = Math.sqrt((1.35 * engine.config.G * M) / r0);

  const posAX = -(mB / M) * sepX;
  const posAZ = -(mB / M) * impactZ;
  const posBX = (mA / M) * sepX;
  const posBZ = (mA / M) * impactZ;

  const velAX = (mB / M) * vApproach;
  const velBX = -(mA / M) * vApproach;

  const coreA = engine.addBody({
    name: 'Core Andromeda-X',
    kind: 'black_hole',
    mass: mA,
    radius: 1.28,
    posX: posAX,
    posY: 0,
    posZ: posAZ,
    velX: velAX,
    velY: 0,
    velZ: 0.08,
    colorTemp: 7400,
    diskNormalX: 0.18,
    diskNormalY: 0.96,
    diskNormalZ: 0.2,
    diskInnerMul: 2.6,
    diskOuterMul: 9.0,
    spin: 0.82,
  })!;

  const coreB = engine.addBody({
    name: 'Core Triangulum-Y',
    kind: 'black_hole',
    mass: mB,
    radius: 0.88,
    posX: posBX,
    posY: 1.5,
    posZ: posBZ,
    velX: velBX,
    velY: -0.02,
    velZ: -(mA / mB) * 0.08,
    colorTemp: 5600,
    diskNormalX: -0.26,
    diskNormalY: 0.94,
    diskNormalZ: -0.22,
    diskInnerMul: 2.6,
    diskOuterMul: 8.5,
    spin: -0.78,
  })!;

  const countA = Math.floor(clampedCount * 0.56);
  const countB = clampedCount - countA;

  populateDiskParticles(
    engine,
    0,
    countA,
    { x: coreA.posX, y: coreA.posY, z: coreA.posZ, vx: coreA.velX, vy: coreA.velY, vz: coreA.velZ, mass: coreA.mass, isBH: true },
    [coreA.diskNormalX, coreA.diskNormalY, coreA.diskNormalZ],
    coreA.radius * 3.3,
    14.0,
    0.5,
    1,
    rng,
    7800
  );

  populateDiskParticles(
    engine,
    countA,
    countB,
    { x: coreB.posX, y: coreB.posY, z: coreB.posZ, vx: coreB.velX, vy: coreB.velY, vz: coreB.velZ, mass: coreB.mass, isBH: true },
    [coreB.diskNormalX, coreB.diskNormalY, coreB.diskNormalZ],
    coreB.radius * 3.3,
    12.0,
    0.45,
    -1,
    rng,
    5400
  );

  engine.initializeState();
  return SCENE_PRESETS[2];
}
