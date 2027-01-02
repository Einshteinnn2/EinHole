import { diskEdge } from '../physics/laws.ts';
import type { MassiveBody } from '../physics/types.ts';
import { PhysicsEngine, DISK_ROOM } from '../physics/engine.ts';
import { createSeededRng } from '../physics/rng.ts';
import { PARTICLE_FLAG_ALIVE, SUPPLIED_GAS } from '../physics/particlePool.ts';
import { circularOrbitalSpeed, DEFAULT_PARTICLE_COUNT } from '../physics/types.ts';
import { mainSequenceTemperature } from '../physics/mainSequence.ts';

export type ScenePresetId = 'gargantua' | 'binary' | 'tidal_collision' | 'cloud' | 'algol' | 'merger';

export interface ScenePresetInfo {
  id: ScenePresetId;
  title: string;
  subtitle: string;
  defaultCameraPos: [number, number, number];
  defaultCameraTarget: [number, number, number];
}

/** Scenes that start with the external gas supply on: the central hole and the two with a ring. */
export const SUPPLIED_SCENES: readonly ScenePresetId[] = ['gargantua', 'binary', 'merger'];

export const SCENE_PRESETS: readonly ScenePresetInfo[] = [
  {
    id: 'gargantua',
    title: 'Gargantua Lab',
    subtitle: 'Одиночная сверхмассивная ЧД, релятивистский диск и звезда у предела Роша',
    defaultCameraPos: [0, 16, 66],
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
  {
    id: 'cloud',
    title: 'Gas Collapse',
    subtitle: 'Rotating cold cloud with self-gravity and no central body',
    defaultCameraPos: [0, 8, 20],
    defaultCameraTarget: [0, 0, 0],
  },
  {
    id: 'algol',
    title: 'Algol',
    subtitle: 'Тесная двойная звезда: лёгкий компонент заполнил полость Роша и отдаёт газ тяжёлому',
    defaultCameraPos: [0, 11, 7],
    defaultCameraTarget: [0, 0, 0],
  },
  {
    id: 'merger',
    title: 'Black Hole Merger',
    subtitle: 'Тесная пара ЧД перед слиянием: гравитационные волны сводят их за секунды',
    defaultCameraPos: [0, 18, 44],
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

/** Heaviest to lightest parcel. */
const MASS_SPAN = 120;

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
  baseTemp: number,
  massFraction = 1,
  slots?: number[]
): void {
  const { t1x, t1y, t1z, t2x, t2y, t2z } = buildBasis(normal[0], normal[1], normal[2]);
  const nLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const nx = normal[0] / nLen;
  const ny = normal[1] / nLen;
  const nz = normal[2] / nLen;

  // At massFraction 1 the disk weighs 1% of the 25-mass hole. A thin disk is stable only
  // while M_disk / M < H/r (Toomre 1964). At 10% a star that crossed it fell in.
  const parcelMass = 0.25 * massFraction / count;
  const G = engine.config.G;
  const c = engine.config.c;
  const usePW = engine.config.usePaczynskiWiita;

  // Parcels differ in mass like clumps in real gas: many light, few heavy
  // (power law, index 2.35). The disk total stays the same.
  const share = new Float64Array(count);
  let shares = 0;
  for (let k = 0; k < count; k++) {
    const u = (k * 0.7548776662466927) % 1;
    share[k] = Math.pow(1 - u * (1 - Math.pow(MASS_SPAN, -1.35)), -1 / 1.35);
    shares += share[k];
  }

  for (let k = 0; k < count; k++) {
    const idx = slots ? slots[k] : startIdx + k;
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
      parcelMass * share[k] * count / shares,
      PARTICLE_FLAG_ALIVE
    );
  }
}

export function loadScenePreset(
  engine: PhysicsEngine,
  presetId: ScenePresetId,
  particleCount: number = DEFAULT_PARTICLE_COUNT
): ScenePresetInfo {
  const clampedCount = Math.min(engine.particles.capacity, Math.max(2000, Math.floor(particleCount)));
  engine.targetParticleCount = clampedCount;
  engine.config.enableGravitationalWaves = true;

  if (presetId === 'cloud') {
    engine.reset(404);
    const rng = createSeededRng(404);
    // A broad rotating envelope and three overdensities. No central attractor,
    // inward velocity or imposed paths. Only the gas supplies the acceleration.
    const centers = [[-2.6, 0.5, 0.7], [2.1, -0.8, 1.4], [0.5, 0.3, -2.1]];
    const cloudMass = 6;
    const omega = 0.35 * Math.sqrt(engine.config.G * cloudMass / 6 ** 3);
    for (let i = 0; i < clampedCount; i++) {
      const core = i % 5 < 3 ? centers[i % 5] : null;
      const spread = core ? 0.85 : 2.8;
      const x = (core?.[0] ?? 0) + spread * gaussianRand(rng);
      const y = (core?.[1] ?? 0) + spread * gaussianRand(rng) * 0.7;
      const z = (core?.[2] ?? 0) + spread * gaussianRand(rng);
      engine.particles.setParticle(
        i, x, y, z, omega * z, 0, -omega * x, 2800, cloudMass / clampedCount
      );
    }
    engine.initializeState();
    return SCENE_PRESETS[3];
  }

  if (presetId === 'algol') {
    engine.reset(505);
    // Algol A and B (Baron et al. 2012): masses 3.17 and 0.70, radius of A 2.73 of a 13.3 orbit,
    // B fills its Roche lobe. The separation of 4 is the scene's scale.
    const mA = 3.17, mB = 0.7, a = 4, total = mA + mB, k = Math.cbrt(mB / mA);
    const lobe = a * 0.49 * k * k / (0.6 * k * k + Math.log(1 + k));
    const speed = Math.sqrt((engine.config.G * total) / a);
    const star = (name: string, mass: number, radius: number, side: number, colorTemp: number) => engine.addBody({
      name, kind: 'star', mass, radius, posX: side * a, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: side * speed,
      colorTemp, diskNormalX: 0, diskNormalY: -1, diskNormalZ: 0, diskInnerMul: 0, diskOuterMul: 0, spin: 0,
    });
    star('Algol A', mA, a * 2.73 / 13.3, -mB / total, 12500);
    star('Algol B', mB, lobe * 1.01, mA / total, 4900);
    engine.initializeState();
    return SCENE_PRESETS[4];
  }

  if (presetId === 'gargantua') {
    engine.reset(101);
    const rng = createSeededRng(101);

    const mBH = 25.0;
    const mStar = 0.55;
    const rStar = 1.8;
    const totalM = mBH + mStar;

    // Inclined bound orbit between 12 and 20, starting inbound. The tidal radius
    // R (M/m)^(1/3) is 6.4, so beta = 0.53: the star is not destroyed at once; it
    // stays on its orbit and loses gas over the fluid Roche limit (~15.7).
    const anomaly = -2 * Math.PI / 3;
    const cos = Math.cos(anomaly);
    const sin = Math.sin(anomaly);
    const { vr, vt, r } = holeOrbit(engine.config.G * totalM, 2.0, 12, 20, 17);
    // Orthonormal periapsis and transverse directions in the orbital plane.
    const position = (u: number, v: number) => r * (cos * u + sin * v);
    const velocity = (u: number, v: number) => (vr * cos - vt * sin) * u + (vr * sin + vt * cos) * v;
    const state = (fraction: number) => ({
      posX: fraction * position(-0.48, -0.8),
      posY: fraction * position(0.64, -0.6),
      posZ: fraction * position(0.6, 0),
      velX: fraction * velocity(-0.48, -0.8),
      velY: fraction * velocity(0.64, -0.6),
      velZ: fraction * velocity(0.6, 0),
    });

    const bh = engine.addBody({
      name: 'Gargantua A*',
      kind: 'black_hole',
      mass: mBH,
      radius: 2.0,
      ...state(-mStar / totalM),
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
      radius: rStar,
      ...state(mBH / totalM),
      colorTemp: mainSequenceTemperature(mStar),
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
      // Retain room for both debris streams even at maximum disk resolution.
      Math.min(clampedCount, Math.floor(DISK_ROOM * engine.particles.capacity)),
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

  if (presetId === 'binary' || presetId === 'merger') {
    // The same pair twice: wide with a disk at each hole, or close and soon to merge.
    const close = presetId === 'merger';
    engine.reset(202);
    const rng = createSeededRng(202);

    const m1 = 18.0;
    const m2 = 12.0;
    const M = m1 + m2;
    // Wide enough that each hole keeps a disk of its own (binaryRoom.law.test.ts).
    const d = close ? 11.5 : 19;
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

    // 70% circumbinary disk, 28% mini-disk around BH1, 22% mini-disk around BH2
    const circCount = Math.floor(clampedCount * 0.50);
    const mini1Count = Math.floor(clampedCount * 0.28);
    const mini2Count = clampedCount - circCount - mini1Count;

    populateDiskParticles(
      engine,
      0,
      circCount,
      { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: M, isBH: false },
      [0, 1, 0],
      close ? 18.5 : 36.0,
      close ? 40.0 : 60.0,
      0.85,
      1,
      rng,
      6000, 0.50
    );

    populateDiskParticles(
      engine,
      circCount,
      mini1Count,
      { x: bh1.posX, y: bh1.posY, z: bh1.posZ, vx: bh1.velX, vy: bh1.velY, vz: bh1.velZ, mass: bh1.mass, isBH: true },
      [bh1.diskNormalX, bh1.diskNormalY, bh1.diskNormalZ],
      bh1.radius * 3.2,
      bh1.radius * (close ? 6.4 : 4.2),
      0.32,
      1,
      rng,
      8200, 0.28
    );

    populateDiskParticles(
      engine,
      circCount + mini1Count,
      mini2Count,
      { x: bh2.posX, y: bh2.posY, z: bh2.posZ, vx: bh2.velX, vy: bh2.velY, vz: bh2.velZ, mass: bh2.mass, isBH: true },
      [bh2.diskNormalX, bh2.diskNormalY, bh2.diskNormalZ],
      bh2.radius * 3.2,
      bh2.radius * (close ? 6.4 : 5.2),
      0.28,
      1,
      rng,
      6800, 0.22
    );

    // The disks are far lighter than the holes, so they are test gas: no self-gravity and no
    // pull on the holes (D'Orazio et al. 2013, doi 10.1093/mnras/stt1787).
    engine.particles.donor.fill(SUPPLIED_GAS, 0, clampedCount);

    // After the reset above: the ring around this pair is supplied from outside.
    engine.ringSupply = Math.hypot(bh2.posX - bh1.posX, bh2.posZ - bh1.posZ);
    engine.initializeState();
    return SCENE_PRESETS[close ? 5 : 1];
  }

  // 'tidal_collision'
  engine.reset(303);
  const rng = createSeededRng(303);

  const mA = 16.0;
  const mB = 11.0;
  const M = mA + mB;

  // A bound ellipse, met on the way in: a = 20, e = 0.45, 22 apart. The holes pass 11
  // apart, inside both disks, so each pass tears tails and bridges out. A
  // closer pass swallows most of the gas. Gravitational waves end it in a merger.
  // The disks start at 8 rs: at 5 rs the gas already sits at the capture threshold,
  // and any pull from the companion drops it into its hole.
  const e = 0.45, far = 22, p = 20 * (1 - e * e);
  const anomaly = -Math.acos((p / far - 1) / e);
  const speed = Math.sqrt((engine.config.G * M) / p);
  const radial = speed * e * Math.sin(anomaly);
  const around = speed * (1 + e * Math.cos(anomaly));

  const posAX = -(mB / M) * far;
  const posBX = (mA / M) * far;
  const velAX = -(mB / M) * radial;
  const velBX = (mA / M) * radial;
  const velAZ = (mB / M) * around;
  const velBZ = -(mA / M) * around;

  const coreA = engine.addBody({
    name: 'Core Andromeda-X',
    kind: 'black_hole',
    mass: mA,
    radius: 1.28,
    posX: posAX,
    posY: 0,
    posZ: 0,
    velX: velAX,
    velY: 0,
    velZ: velAZ,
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
    posY: 0,
    posZ: 0,
    velX: velBX,
    velY: 0,
    velZ: velBZ,
    colorTemp: 5600,
    diskNormalX: -0.26,
    diskNormalY: 0.94,
    diskNormalZ: -0.22,
    diskInnerMul: 2.6,
    diskOuterMul: 8.5,
    spin: 0.78,
  })!;

  const countA = Math.floor(clampedCount * 0.56);
  const countB = clampedCount - countA;

  populateDiskParticles(
    engine,
    0,
    countA,
    { x: coreA.posX, y: coreA.posY, z: coreA.posZ, vx: coreA.velX, vy: coreA.velY, vz: coreA.velZ, mass: coreA.mass, isBH: true },
    [coreA.diskNormalX, coreA.diskNormalY, coreA.diskNormalZ],
    coreA.radius * 8,
    18.0,
    0.5,
    1,
    rng,
    7800, 0.56
  );

  populateDiskParticles(
    engine,
    countA,
    countB,
    { x: coreB.posX, y: coreB.posY, z: coreB.posZ, vx: coreB.velX, vy: coreB.velY, vz: coreB.velZ, mass: coreB.mass, isBH: true },
    [coreB.diskNormalX, coreB.diskNormalY, coreB.diskNormalZ],
    coreB.radius * 8,
    15.0,
    0.45,
    1,
    rng,
    5400, 0.44
  );

  engine.initializeState();
  return SCENE_PRESETS[2];
}

/**
 * A hole that enters the scene brings its own gas, so two holes can pull each
 * other's matter into tails and bridges.
 */
export function addDiskAround(engine: PhysicsEngine, hole: MassiveBody, random: () => number, massScale = 1): number {
  const p = engine.particles;
  // A quarter of the main disk, at the chosen resolution, in any free slot.
  const wanted = Math.round(0.24 * engine.targetParticleCount);
  const rs = hole.radius;
  let rMax = rs * 14;
  for (const other of engine.bodies) {
    if (other === hole || !other.active || other.kind !== 'black_hole') continue;
    const d = Math.hypot(other.posX - hole.posX, other.posY - hole.posY, other.posZ - hole.posZ);
    rMax = diskEdge(rMax, Math.max(rs, 0.5), d, hole.mass, other.mass);
  }
  if (rMax === 0) return 0;
  // Older gas must reach the present before new gas joins it.
  engine.flushBulkDrift();
  const slots: number[] = [];
  while (slots.length < wanted && p.aliveCount + slots.length < p.capacity) {
    const slot = p.acquireSlot(p.capacity);
    if (p.flags[slot]) break;
    slots.push(slot);
  }
  if (!slots.length) return 0;
  populateDiskParticles(engine, 0, slots.length,
    { x: hole.posX, y: hole.posY, z: hole.posZ, vx: hole.velX, vy: hole.velY, vz: hole.velZ, mass: hole.mass, isBH: true },
    [hole.diskNormalX, hole.diskNormalY, hole.diskNormalZ], rs * 3.15, rMax, 0.3, hole.spin >= 0 ? 1 : -1,
    random, hole.colorTemp, 0.24 * massScale, slots);
  for (const slot of slots) engine.thrown.slots.add(slot);
  engine.initializeState();
  return slots.length;
}

/**
 * State at radius `r`, moving inward, on the bound orbit with pericentre `rp`
 * and apocentre `ra` in the Paczynski-Wiita potential -mu/(r - rs).
 */
function holeOrbit(mu: number, rs: number, rp: number, ra: number, start: number) {
  const r = Math.min(start, 0.98 * ra);
  const phi = (x: number) => -mu / (x - rs);
  const l2 = 2 * (phi(ra) - phi(rp)) / (1 / (rp * rp) - 1 / (ra * ra));
  const vt = Math.sqrt(l2) / r;
  const energy = l2 / (2 * rp * rp) + phi(rp);
  return { r, vt, vr: -Math.sqrt(Math.max(0, 2 * (energy - phi(r)) - vt * vt)) };
}

/**
 * Send one more star inbound on an eccentric ellipse whose pericentre lies inside
 * the fluid Roche limit but outside the tidal radius: it stays in orbit and gravity
 * alone strips gas from it at each passage. Orbit plane is random.
 */
export function spawnInfallingStar(
  engine: PhysicsEngine,
  random: () => number = Math.random,
  kind: 'star' | 'planet' = 'star'
): boolean {
  const planet = kind === 'planet';
  const bh = engine.bodies.find((b) => b.active && b.kind === 'black_hole');
  if (!bh) return false;
  const anomaly = -0.75 * Math.PI;
  // Periapsis axis u and transverse axis v of a gently inclined plane.
  const node = random() * 2 * Math.PI;
  const tilt = 0.15 + 0.35 * random();
  const u = [Math.cos(node), 0, Math.sin(node)];
  const v = [-Math.sin(node) * Math.cos(tilt), Math.sin(tilt), Math.cos(node) * Math.cos(tilt)];
  const at = (cu: number, cv: number, i: number) => cu * u[i] + cv * v[i];
  // Bodies loose enough to reach their tidal radius outside the hole.
  const mass = planet ? 0.02 + 0.01 * random() : 0.3 + 0.15 * random();
  const radius = planet ? 0.6 + 0.1 * random() : 1.4 + 0.3 * random();
  // Pericentre outside the tidal radius (beta = 0.55, Guillochon & Ramirez-Ruiz 2013)
  // and outside the plunge limit: the body stays in orbit.
  const rt = radius * Math.cbrt(bh.mass / mass);
  const rp = Math.max(2.8 * bh.radius, rt / 0.55);
  const { vr, vt, r } = holeOrbit(engine.config.G * (bh.mass + mass), bh.radius, rp, 9 * rp, 2.6 * rt);
  const pu = r * Math.cos(anomaly), pv = r * Math.sin(anomaly);
  const vu = vr * Math.cos(anomaly) - vt * Math.sin(anomaly);
  const vv = vr * Math.sin(anomaly) + vt * Math.cos(anomaly);
  return engine.addBody({
    name: planet ? 'Infalling planet' : 'Infalling star',
    kind,
    mass,
    radius,
    posX: bh.posX + at(pu, pv, 0), posY: bh.posY + at(pu, pv, 1), posZ: bh.posZ + at(pu, pv, 2),
    velX: bh.velX + at(vu, vv, 0), velY: bh.velY + at(vu, vv, 1), velZ: bh.velZ + at(vu, vv, 2),
    colorTemp: planet ? 2600 + 900 * random() : mainSequenceTemperature(mass),
    diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0,
    diskInnerMul: 0, diskOuterMul: 0, spin: 0,
  }) !== null;
}
