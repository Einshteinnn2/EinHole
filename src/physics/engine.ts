import {
  DEFAULT_PHYSICS_CONFIG,
  DEFAULT_PARTICLE_COUNT,
  DISK_ASPECT,
  PAIR_DISK_ASPECT,
  RING_ESCAPE_RADIUS,
  RING_SUPPLY_RADIUS,
  MAX_MASSIVE_BODIES,
  MAX_PARTICLES,
  SCENE_RADIUS,
  circularOrbitalSpeed,
  schwarzschildRadius,
  DONOR_RATE,
  DEBRIS_BUDGET,
  DEBRIS_LIFE,
} from './types.ts';
import { captureRadius, dragShare, holePull } from './laws.ts';
import { GasGravity } from './gasGravity.ts';
import { mainSequenceTemperature } from './mainSequence.ts';
import { GasCollisions, DENSITY_CELL, mergeDebris } from './collisions.ts';
import type {
  ImpulseParams,
  MassiveBody,
  BodyKind,
  PhysicsConfig,
  SystemMetrics,
  TidalField,
} from './types.ts';
import {
  PARTICLE_FLAG_ALIVE,
  PARTICLE_FLAG_ASLEEP,
  PARTICLE_FLAG_TIDAL,
  ParticlePool,
  SUPPLIED_GAS,
} from './particlePool.ts';

/**
 * Deterministic fast PRNG (Mulberry32) so scenes and tidal stripping are reproducible.
 */
export function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pure TypeScript, headless-testable gravitational physics engine.
 * - Massive bodies (N <= 16): O(N^2) pairwise Newtonian gravity with symplectic KDK Leapfrog.
 * - Self-gravitating gas (up to 50,000 parcels): KDK Leapfrog with toggleable Paczynski-Wiita
 *   pseudo-Newtonian potential near black holes (capture of gas and bodies at 2 R_s,
 *   the marginally bound orbit).
 */
/** Length/width of an n = 3/2 star at Roche contact (Antonetti & Goodman 2022, Table 1, q = 1e-4). */
const CONTACT_STRETCH = (10.686 / 6.902) ** (2 / 3);
/** Mirrored parcel pairs a fully disrupted star breaks into. */
const DISRUPTION_PAIRS = 1200;
/** Gas parcels each star sheds in a merger. Our choice: enough to show the tails. */
const COLLISION_PARCELS = 300;

/** Simulated seconds in which colliding parcels lose most relative motion. */
const COLLISION_TIME = 0.8;
/** CPU time a frame may spend on physics; leaves drawing room at 60 frames a second. */
const STEP_BUDGET_MS = 12;
/** Ten times speed at 60 frames a second. The GPU gas follows at most 0.2 s a frame. */
const MAX_SUBSTEPS = 20;

/**
 * The new hole's horizon swings as cos(ωt)·e^(-t/τ): the fundamental
 * quadrupole mode of a Schwarzschild hole, Mω = 0.37367, M/τ = 0.08896
 * (Berti, Cardoso & Starinets 2009), with M = rs/2 and time in M/c.
 */
export function ringdown(rs: number, c: number, t: number): number {
  const perSecond = (2 * c) / rs;
  return Math.cos(0.37367 * perSecond * t) * Math.exp(-0.08896 * perSecond * t);
}

/**
 * Paczynski-Wiita pull of a hole as acceleration per unit mass and per unit of
 * separation (arXiv:0904.0913). The floor at 0.05 rs only keeps the number finite:
 * gas and bodies are swallowed at 2 rs, before the pull diverges.
 */
/** Blandford-Znajek jet power over the rest-mass inflow, for a disk that holds as much magnetic
 *  flux as it can (Tchekhovskoy et al. 2010, eq. for P(Omega_H); 2011, flux phi = 50). */
export function jetEfficiency(spin: number): number {
  const a = Math.min(Math.abs(spin), 1);
  const w = a / (2 * (1 + Math.sqrt(1 - a * a))); // horizon rotation, Omega_H r_g / c
  // kappa = 0.05 (field shape, Tchekhovskoy 2010), phi = 50.
  return 0.05 / (4 * Math.PI) * 50 ** 2 * w * w * (1 + 1.38 * w * w - 9.2 * w ** 4);
}

/** Share of the pool the gas disks may fill. The rest, 6000 of 50,000, holds old merged debris
 *  (up to about 3000) and one whole torn star (2 × DISRUPTION_PAIRS). */
export const DISK_ROOM = 0.88;

/** Seconds of scene time over which the inflow into a hole is averaged. Our choice: long against
 *  the arrival of single parcels, short against the draining of a disk. */
const INFLOW_TIME = 5;

/** Roche lobe radius of a star with q = its mass / companion mass, per separation. */
function rocheLobe(q: number): number {
  const k = Math.cbrt(q);
  return 0.49 * k * k / (0.6 * k * k + Math.log(1 + k));
}

/** Distance of the inner Lagrange point from the donor, per separation: where the two pulls
 *  and the centrifugal force cancel on the line between the stars (circular orbit). */
function innerPoint(donor: number, companion: number): number {
  let low = 0, high = 1;
  for (let i = 0; i < 40; i++) {
    const x = (low + high) / 2;
    const force = companion / (1 - x) ** 2 - donor / x ** 2 + (donor + companion) * x - companion;
    if (force < 0) low = x; else high = x;
  }
  return low;
}

/** Potential of that pull, per unit of both masses. */
function holePotential(G: number, rs: number, r: number): number {
  return -G / Math.max(r - rs, 0.05 * rs);
}

/** A drag shorter than this share of the distance is a tap: a finger that trembles. */
const TAP_DRAG = 0.12;

/** Unit vector along the orbit that turns with the hole's disk. Null above its pole. */
function progradeTangent(hole: MassiveBody, rx: number, ry: number, rz: number): [number, number, number] | null {
  const tx = hole.diskNormalY * rz - hole.diskNormalZ * ry;
  const ty = hole.diskNormalZ * rx - hole.diskNormalX * rz;
  const tz = hole.diskNormalX * ry - hole.diskNormalY * rx;
  const length = Math.hypot(tx, ty, tz);
  if (length < 1e-6) return null;
  const k = (hole.spin >= 0 ? 1 : -1) / length;
  return [tx * k, ty * k, tz * k];
}

/** Where a thing is and how it moves. */
type Frame = Pick<MassiveBody, 'posX' | 'posY' | 'posZ' | 'velX' | 'velY' | 'velZ'>;

/** Index of the hole in whose Hill region the point lies (half way to every other), else -1. */
function hillOwner(holes: readonly (Frame & { mass: number })[], x: number, y: number, z: number): number {
  let owner = -1, pull = 0;
  holes.forEach((h, j) => {
    const strength = h.mass / ((x - h.posX) ** 2 + (y - h.posY) ** 2 + (z - h.posZ) ** 2);
    if (strength > pull) { pull = strength; owner = j; }
  });
  const o = holes[owner];
  return o && holes.every((h) => h === o || Math.hypot(x - o.posX, y - o.posY, z - o.posZ)
    < 0.5 * Math.hypot(h.posX - o.posX, h.posY - o.posY, h.posZ - o.posZ)) ? owner : -1;
}

function barycentre(bodies: readonly (Frame & { mass: number })[]): Frame {
  const c = { posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0 };
  const M = bodies.reduce((sum, b) => sum + b.mass, 0);
  for (const b of bodies) {
    const w = b.mass / M;
    c.posX += w * b.posX; c.posY += w * b.posY; c.posZ += w * b.posZ;
    c.velX += w * b.velX; c.velY += w * b.velY; c.velZ += w * b.velZ;
  }
  return c;
}

export class PhysicsEngine {
  readonly config: PhysicsConfig;
  readonly bodies: MassiveBody[] = [];
  readonly particles: ParticlePool;

  simTime = 0;
  stepCount = 0;
  absorbedTotal = 0;
  targetParticleCount = DEFAULT_PARTICLE_COUNT;

  private accumulator = 0;
  /** Milliseconds clock of the physics time budget. */
  now: () => number = () => performance.now();
  /** Smoothed physics milliseconds and steps of a frame. */
  private frameMs = 0;
  private frameSteps = 0;
  private initialEnergy = 0;
  private energyInitialized = false;
  private nextBodyId = 1;
  private rng = createSeededRng(42);

  private readonly holes: MassiveBody[] = [];
  private readonly tidal: number[] = [];
  /** Per disrupted star: the density its debris had at the break-up, as the gas grid read it. */
  readonly donorDensity = new Map<number, number>();
  /** Slots of break-up debris that no gas pass has seen yet. */
  private readonly unmeasured = new Map<number, number[]>();
  private bulkElapsed = 0;
  /** Valid only while one step or one flush runs: anything may change in between. */
  private system = { fresh: false, mass: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
  /** Per hole id: gas swallowed in this step, and the averaged inflow rate. */
  private readonly inflow = new Map<number, { eaten: number; rate: number }>();
  /** Per hole id: the last disk inflow and the step that measured it. */
  private readonly diskRate = new Map<number, { step: number; rate: number }>();
  private readonly gas: GasGravity;
  private readonly collisions: GasCollisions;
  // The reaction shares the exact same kick interval as the gas.
  private readonly recoil = new Float64Array(3 * MAX_MASSIVE_BODIES);
  private pairStride = 1;
  private gasStride = 1;
  private gasPhase = 0;
  /** Black hole mergers since scene reset, and where the last one happened. */
  mergers = 0;
  lastMerger: { time: number; x: number; y: number; z: number; hole: number } | null = null;

  /** Mass injected by the external accretion supply since scene reset. */
  suppliedMass = 0;
  private donorDue = 0;
  /** Mass of one disk parcel, set by the scene's gas; the donor returns parcels of this mass. */
  private diskParcelMass = 0;
  /** Two holes inside a common ring: their separation when the scene made it, 0 without a ring.
   *  Swallowed and flung-out gas comes back at the ring's inner side. A scene sets this. */
  ringSupply = 0;
  /** Product of the factors of scaleGasMass, for gas that the card got before a change. */
  gasScale = 1;
  /** True while the gas of the graphics card runs: it then counts what falls into the holes. */
  cardGas = false;
  /** The holes as they were when the card took the test gas, or null while the engine steps it. */
  private sleptHoles: (Frame & { id: number; mass: number })[] | null = null;
  /** Mass of card-counted test gas not yet a whole parcel in the tally. */
  private sleptFallen = 0;

  constructor(config?: Partial<PhysicsConfig>, particleCapacity: number = MAX_PARTICLES) {
    this.config = { ...DEFAULT_PHYSICS_CONFIG, ...config };
    this.particles = new ParticlePool(particleCapacity);
    this.gas = new GasGravity(particleCapacity);
    this.collisions = new GasCollisions(particleCapacity);
  }

  /** Impulses not yet given to the gas on the graphics card; the gas layer takes them. */
  readonly impulses: ImpulseParams[] = [];

  reset(seed = 42): void {
    this.impulses.length = 0;
    this.bodies.length = 0;
    this.particles.clear();
    this.bulkElapsed = 0;
    this.inflow.clear();
    this.diskRate.clear();
    this.tidal.length = 0;
    this.donorDensity.clear();
    this.unmeasured.clear();
    this.mergers = 0;
    this.lastMerger = null;
    this.simTime = 0;
    this.stepCount = 0;
    this.absorbedTotal = 0;
    this.suppliedMass = 0;
    this.donorDue = 0;
    this.diskParcelMass = 0;
    this.ringSupply = 0;
    this.cardGas = false;
    this.sleptHoles = null;
    this.sleptFallen = 0;
    this.gasScale = 1;
    this.accumulator = 0;
    this.initialEnergy = 0;
    this.energyInitialized = false;
    this.nextBodyId = 1;
    this.rng = createSeededRng(seed);
  }

  addBody(
    partial: Omit<MassiveBody, 'id' | 'accX' | 'accY' | 'accZ' | 'flareEnergy' | 'absorbedCount' | 'active'> & {
      radius?: number;
    }
  ): MassiveBody | null {
    if (!(Math.hypot(partial.posX, partial.posY, partial.posZ) <= SCENE_RADIUS)) return null;
    let free = this.bodies.findIndex(b => !b.active);
    if (free < 0 && this.bodies.length >= MAX_MASSIVE_BODIES) {
      // Only a body that left for good gives up its slot, and only when one is needed.
      this.system.fresh = false;
      free = this.bodies.findIndex(
        b => this.leftForGood(b.posX, b.posY, b.posZ, b.velX, b.velY, b.velZ, b));
      if (free < 0) return null;
    }
    const radius =
      partial.kind === 'black_hole'
        ? schwarzschildRadius(partial.mass, this.config.G, this.config.c)
        : partial.radius;

    const nLen = Math.hypot(partial.diskNormalX, partial.diskNormalY, partial.diskNormalZ) || 1;

    const body: MassiveBody = {
      id: this.nextBodyId++,
      name: partial.name,
      kind: partial.kind,
      mass: partial.mass,
      radius,
      posX: partial.posX,
      posY: partial.posY,
      posZ: partial.posZ,
      velX: partial.velX,
      velY: partial.velY,
      velZ: partial.velZ,
      accX: 0,
      accY: 0,
      accZ: 0,
      colorTemp: partial.colorTemp,
      diskNormalX: partial.diskNormalX / nLen,
      diskNormalY: partial.diskNormalY / nLen,
      diskNormalZ: partial.diskNormalZ / nLen,
      diskInnerMul: partial.diskInnerMul,
      diskOuterMul: partial.diskOuterMul,
      spin: partial.spin,
      flareEnergy: 0,
      absorbedCount: 0,
      active: true,
    };
    if (free < 0) this.bodies.push(body);
    else {
      this.bodies[free].active = false;
      this.bodies[free] = body;
    }
    this.energyInitialized = false;
    return body;
  }

  /**
   * Must be called after scene initialization so initial accelerations and E0 are exact.
   */
  initializeState(): void {
    this.flushBulkDrift();
    // Gas added, moved or reweighted by the user was not compressed: measure its density afresh.
    this.particles.density.fill(-1);
    if (!this.diskParcelMass) {
      const p = this.particles;
      let sum = 0, disk = 0;
      for (let i = 0; i < p.count; i++) {
        if (p.flags[i] === PARTICLE_FLAG_ALIVE) { sum += p.mass[i]; disk++; }
      }
      this.diskParcelMass = disk ? sum / disk : 0;
    }
    this.tidal.length = 0;
    for (let i = 0; i < this.particles.count; i++) {
      if (this.particles.flags[i] & PARTICLE_FLAG_TIDAL) this.tidal.push(i);
    }
    this.syncBlackHoleRadii();
    this.computeMassiveAccelerations();
    // Resolve massive pairs and tidal drift at 120 Hz. Above 16k parcels,
    // sample the disk at 20 Hz and its weaker self-field at 4 Hz. Keep
    // every outer kick aligned with a full inner step.
    const n = this.particles.count;
    const disk = this.bodies.length > 0;
    this.gasStride = n <= 256 ? 1 : !disk ? 6 : n <= 16384 ? 24 : 30;
    // Without bodies only the gas kick changes a velocity, so waiting for it costs no accuracy.
    this.pairStride = n <= 4096 ? 1 : !disk ? this.gasStride : n <= 16384 ? 4 : 6;
    this.gasPhase = 0;
    this.computeParticleAccelerations();
    if (this.particles.count) this.gas.compute(this.particles, this.config.G, this.config.softening);
    const { totalEnergy } = this.computeEnergyRaw();
    this.initialEnergy = totalEnergy;
    this.energyInitialized = true;
  }

  syncBlackHoleRadii(): void {
    const G = this.config.G;
    const c = this.config.c;
    const invC2 = 1 / (c * c);
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      if (b.active && b.kind === 'black_hole') {
        b.radius = 2 * G * b.mass * invC2;
      }
    }
  }

  /** Simulated seconds that bodies and debris are behind the current frame. */
  get frameLag(): number {
    return Math.min(this.accumulator, this.config.fixedDt);
  }

  /**
   * The same for disk gas, whose drift is applied only every few steps. Its
   * velocity is constant meanwhile, so position + velocity * lag is exact and
   * the picture moves every frame at any time speed.
   */
  get gasLag(): number {
    return this.bulkElapsed + this.frameLag;
  }

  /**
   * Fixed-timestep accumulator update independent of FPS.
   * Returns number of physics substeps executed.
   */
  update(frameDt: number): number {
    if (frameDt <= 0) return 0;
    const clamped = Math.min(frameDt, this.config.maxFrameDt) * this.config.timeScale;
    this.accumulator += clamped;

    const dt = this.config.fixedDt;
    let steps = 0;
    // These many steps always run; a count alone held large scenes at 3x
    // whatever the speed slider said. More follow while the average frame has
    // time for them: the average, because the gas solve costs a burst now and then.
    const sure = this.particles.count > 4096 ? 6 : 16;
    const fits = this.frameSteps ? Math.floor(STEP_BUDGET_MS * this.frameSteps / Math.max(this.frameMs, 1e-9)) : 0;
    const limit = Math.max(sure, Math.min(MAX_SUBSTEPS, fits));
    const start = this.now();

    while (this.accumulator >= dt && steps < limit) {
      this.step(dt);
      this.accumulator -= dt;
      steps++;
    }
    if (steps) {
      this.frameMs += 0.05 * (this.now() - start - this.frameMs);
      this.frameSteps += 0.05 * (steps - this.frameSteps);
    }
    if (this.accumulator > dt * sure) {
      this.accumulator = dt * sure;
    }
    return steps;
  }

  /**
   * Single symplectic KDK Leapfrog (Velocity Verlet) step.
   */
  step(dt: number): void {
    this.system.fresh = false;
    if (!this.energyInitialized) {
      this.initializeState();
    }
    // Once a second: old torn gas is merged, not removed, so its number stays low.
    if (this.stepCount % 120 === 0) {
      mergeDebris(this.particles, DEBRIS_LIFE, DEBRIS_BUDGET);
      // A merged-away parcel leaves the tidal list, or its slot would move twice when reused.
      let kept = 0;
      for (const i of this.tidal) {
        if (this.particles.flags[i] & PARTICLE_FLAG_TIDAL) this.tidal[kept++] = i;
      }
      this.tidal.length = kept;
    }

    this.sleepOrWake();
    const halfDt = 0.5 * dt;
    const bodies = this.bodies;
    const nBodies = bodies.length;

    const startPair = this.gasPhase % this.pairStride === 0;
    const endPair = (this.gasPhase + 1) % this.pairStride === 0;
    const pairDt = halfDt * this.pairStride;
    // 1. Massive bodies: K1 (half-kick) + D (drift)
    for (let i = 0; i < nBodies; i++) {
      const b = bodies[i];
      if (!b.active) continue;
      b.velX += b.accX * halfDt;
      b.velY += b.accY * halfDt;
      b.velZ += b.accZ * halfDt;

      if (startPair && this.pairStride > 1) {
        b.velX += this.recoil[3 * i] * (pairDt - halfDt);
        b.velY += this.recoil[3 * i + 1] * (pairDt - halfDt);
        b.velZ += this.recoil[3 * i + 2] * (pairDt - halfDt);
      }
      b.posX += b.velX * dt;
      b.posY += b.velY * dt;
      b.posZ += b.velZ * dt;

      if (b.flareEnergy > 0) {
        b.flareEnergy = Math.max(0, b.flareEnergy - dt * 0.65);
      }
    }

    // Nested KDK. The slow gas-gas kick surrounds a group of fast body
    // steps. Each boundary impulse uses the gas population at that instant.
    if (this.gasPhase === 0) this.kickGas(halfDt * this.gasStride);
    this.driftAndCapture(dt, startPair ? pairDt : 0, endPair);
    this.supplyFromDonor(dt);
    for (const b of bodies) {
      if (!b.active || b.kind === 'black_hole') continue;
      for (const bh of bodies) {
        if (!bh.active || bh.kind !== 'black_hole') continue;
        const d2 = (bh.posX - b.posX) ** 2 + (bh.posY - b.posY) ** 2 + (bh.posZ - b.posZ) ** 2;
        if (d2 <= captureRadius(bh.radius, this.config.absorptionRadiusMul) ** 2) {
          // A body swallowed whole never became a gas flow: it feeds no jet.
          this.accrete(bh, b.mass, b.velX, b.velY, b.velZ);
          b.active = false;
          b.mass = 0;
          break;
        }
      }
    }
    if (this.config.enableTidalDisruption && nBodies >= 2) this.processTidalDisruption(dt);

    this.radiateAndMerge(dt);

    // Resolve all mass transfers before evaluating either side of each pair.
    this.computeMassiveAccelerations();
    if (endPair) this.computeParticleAccelerations(pairDt);
    for (let i = 0; i < nBodies; i++) {
      const b = bodies[i];
      if (endPair && this.pairStride > 1 && b.active) {
        b.velX += this.recoil[3 * i] * (pairDt - halfDt);
        b.velY += this.recoil[3 * i + 1] * (pairDt - halfDt);
        b.velZ += this.recoil[3 * i + 2] * (pairDt - halfDt);
      }
      if (!b.active) continue;
      b.velX += b.accX * halfDt;
      b.velY += b.accY * halfDt;
      b.velZ += b.accZ * halfDt;
    }
    const p = this.particles;

    if (++this.gasPhase === this.gasStride) {
      this.gasPhase = 0;
      if (p.count) this.gas.compute(p, this.config.G, this.config.softening);
      // Positions are synchronous here, so neighbours really are neighbours.
      this.collisions.apply(p, 1 - Math.exp(-dt * this.gasStride / COLLISION_TIME));
      if (this.gasStride < 3) this.collisions.compress(p, dt * this.gasStride, bodies, this.config.G);
      this.kickGas(halfDt * this.gasStride);
    } else if (this.gasStride >= 3) {
      // The density pass takes two later steps, so it adds to no collision step.
      const part = this.pairStride < this.gasStride ? this.pairStride : Math.floor(this.gasStride / 3);
      if (this.gasPhase === part) this.collisions.deposit(p);
      else if (this.gasPhase === 2 * part) this.collisions.heat(p, dt * this.gasStride, bodies, this.config.G);
    }
    if (this.unmeasured.size) this.measureDonors();

    for (const fed of this.inflow.values()) {
      fed.rate += (fed.eaten - fed.rate * dt) / INFLOW_TIME;
      fed.eaten = 0;
    }
    this.simTime += dt;
    this.stepCount++;
  }


  /**
   * Black hole pairs. Gravitational waves carry orbital energy away (2.5PN
   * radiation reaction, Peters inspiral). Touching horizons merge into one
   * hole, conserving mass and linear momentum.
   */
  private radiateAndMerge(dt: number): void {
    const bodies = this.bodies;
    const { G, c, enableGravitationalWaves } = this.config;
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j];
        if (a.active && b.active && a.kind === 'star' && b.kind === 'star') {
          this.collideStars(a, b);
          continue;
        }
        if (!a.active || !b.active || a.kind !== 'black_hole' || b.kind !== 'black_hole') continue;
        const x = a.posX - b.posX, y = a.posY - b.posY, z = a.posZ - b.posZ;
        const r = Math.hypot(x, y, z);
        const M = a.mass + b.mass;
        const touch = a.radius + b.radius;
        if (r <= touch) {
          this.merge(a.mass >= b.mass ? a : b, a.mass >= b.mass ? b : a);
          continue;
        }
        if (!enableGravitationalWaves) continue;
        const vx = a.velX - b.velX, vy = a.velY - b.velY, vz = a.velZ - b.velZ;
        const v2 = vx * vx + vy * vy + vz * vz;
        const radial = (x * vx + y * vy + z * vz) / r;
        const scale = (8 * G * G * a.mass * b.mass) / (5 * c ** 5 * r ** 3);
        const along = (scale * (3 * v2 + (17 * G * M) / (3 * r)) * radial) / r;
        const drag = scale * (v2 + (3 * G * M) / r);
        // Bounded so a single step can never reverse the relative motion.
        const limit = Math.min(1, 0.05 / Math.max(drag * dt, 1e-12));
        const kx = (along * x - drag * vx) * dt * limit;
        const ky = (along * y - drag * vy) * dt * limit;
        const kz = (along * z - drag * vz) * dt * limit;
        const wa = b.mass / M, wb = a.mass / M;
        a.velX += kx * wa; a.velY += ky * wa; a.velZ += kz * wa;
        b.velX -= kx * wb; b.velY -= ky * wb; b.velZ -= kz * wb;
      }
    }
  }

  private merge(keep: MassiveBody, gone: MassiveBody): void {
    const M = keep.mass + gone.mass;
    const mix = (a: number, b: number) => (a * keep.mass + b * gone.mass) / M;
    keep.posX = mix(keep.posX, gone.posX);
    keep.posY = mix(keep.posY, gone.posY);
    keep.posZ = mix(keep.posZ, gone.posZ);
    keep.velX = mix(keep.velX, gone.velX);
    keep.velY = mix(keep.velY, gone.velY);
    keep.velZ = mix(keep.velZ, gone.velZ);
    // Gravitational waves radiate mass away (non-spinning fit, 4.8% at equal mass).
    // The sudden loss loosens every orbit, so the gas around it rings.
    const eta = (keep.mass * gone.mass) / (M * M);
    const remnant = M * (1 - 0.0572 * eta - 0.544 * eta * eta);
    keep.mass = remnant;
    keep.radius = schwarzschildRadius(remnant, this.config.G, this.config.c);
    keep.flareEnergy = 3;
    keep.diskOuterMul = Math.min(keep.diskOuterMul, 5);
    keep.absorbedCount += gone.absorbedCount;
    // The remnant keeps the gas flows of both holes.
    const lost = this.inflow.get(gone.id);
    if (lost) {
      const fed = this.inflow.get(keep.id);
      if (fed) { fed.eaten += lost.eaten; fed.rate += lost.rate; } else this.inflow.set(keep.id, lost);
      this.inflow.delete(gone.id);
    }
    gone.active = false;
    gone.mass = 0;
    this.mergers++;
    // The ring belonged to the pair that is gone.
    this.ringSupply = 0;
    this.lastMerger = { time: this.simTime, x: keep.posX, y: keep.posY, z: keep.posZ, hole: keep.id };
  }

  /**
   * Two stars that touch merge when the pass loses enough orbit energy in the stars: periastron
   * inside the capture radius of Lai, Rasio & Shapiro 1993 as given by Rose et al. (eq. 1,
   * arXiv 2511.01811), or an orbit that is already bound. The remnant sheds the mass share of
   * Lombardi et al. 2002 (eq. 1, doi 10.1086/339060), with the radii of an n = 3 polytrope. The
   * shed gas starts just outside the remnant, on the far side of each star. Ejected means unbound:
   * it moves out at the escape speed and keeps the sideways motion of its star, which winds the
   * tails. The remnant takes what is left of mass centre, momentum and angular momentum (as its
   * rotation). Our choices: the cap shape, and a remnant radius that keeps the volume.
   * Not modelled: capture without contact, the mass lost in a pass that does not capture, and
   * gas that later falls back onto the remnant changing its rotation.
   */
  private collideStars(a: MassiveBody, b: MassiveBody): void {
    const x = b.posX - a.posX, y = b.posY - a.posY, z = b.posZ - a.posZ;
    const r = Math.hypot(x, y, z), touch = a.radius + b.radius;
    if (r > touch) return;
    const vx = b.velX - a.velX, vy = b.velY - a.velY, vz = b.velZ - a.velZ;
    const mu = this.config.G * (a.mass + b.mass);
    // The softened potential of the pair force, so the energy stays the same through the pass.
    const energy = (vx * vx + vy * vy + vz * vz) / 2 - mu / Math.hypot(r, this.config.softening);
    const h2 = (y * vz - z * vy) ** 2 + (z * vx - x * vz) ** 2 + (x * vy - y * vx) ** 2;
    const periastron = h2 / (mu * (1 + Math.sqrt(Math.max(0, 1 + (2 * energy * h2) / mu ** 2))));
    if (energy > 0) {
      // u = speed at infinity over escape speed at contact. The fit is for equal stars; unequal
      // ones use the mean mass (our choice). A mass unit is a solar mass.
      const u = Math.sqrt((energy * touch) / mu);
      const capture = 0.95 * ((a.mass + b.mass) / 10) ** 0.064 * (0.112 / u) ** (0.18 + Math.sqrt(u / 5.65));
      if (periastron > capture * touch) return;
    }
    const total = a.mass + b.mass;
    const share = 0.157 * (a.mass * b.mass / total ** 2) * (0.4652 * touch) / (0.2833 * touch + 1.8 * periastron);

    const p = this.particles;
    const at = (axis: 'posX' | 'posY' | 'posZ' | 'velX' | 'velY' | 'velZ') => (a[axis] * a.mass + b[axis] * b.mass) / total;
    const com = [at('posX'), at('posY'), at('posZ')], cv = [at('velX'), at('velY'), at('velZ')];
    const reduced = (a.mass * b.mass) / total;
    const orbit = [reduced * (y * vz - z * vy), reduced * (z * vx - x * vz), reduced * (x * vy - y * vx)];
    const radius = Math.cbrt(a.radius ** 3 + b.radius ** 3);
    const n = r > 0 ? [x / r, y / r, z / r] : [1, 0, 0];
    const flat = Math.hypot(n[0], n[2]);
    const u = flat > 0 ? [n[2] / flat, 0, -n[0] / flat] : [1, 0, 0];
    const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    // What the shed gas takes, about the centre of mass and in its frame.
    let shed = 0;
    const moment = [0, 0, 0], momentum = [0, 0, 0], turned = [0, 0, 0];
    const count = Math.max(0, Math.min(COLLISION_PARCELS, Math.floor((p.capacity - p.aliveCount) / 2)));
    for (const star of [a, b]) {
      const side = star === a ? -1 : 1;
      const mass = count ? (share * star.mass) / count : 0;
      const own = [star.velX - cv[0], star.velY - cv[1], star.velZ - cv[2]];
      let emitted = 0;
      for (let k = 0; k < count; k++) {
        const slot = p.acquireSlot(p.capacity);
        if (p.flags[slot]) break; // taken, asleep included
        // A uniform cap of half angle 60 degrees around the star's side.
        const cos = 1 - 0.5 * ((k + 0.5) / count), sin = Math.sqrt(1 - cos * cos), turn = k * 2.399963;
        const dir = [0, 1, 2].map((i) => side * cos * n[i] + sin * (Math.cos(turn) * u[i] + Math.sin(turn) * v[i]));
        const d = 1.02 * radius;
        const q = dir.map((c) => c * d);
        const out = Math.sqrt((2 * mu) / d), along = own[0] * dir[0] + own[1] * dir[1] + own[2] * dir[2];
        const w = [0, 1, 2].map((i) => out * dir[i] + own[i] - along * dir[i]);
        for (let i = 0; i < 3; i++) {
          const j = (i + 1) % 3, l = (i + 2) % 3;
          moment[i] += mass * q[i];
          momentum[i] += mass * w[i];
          turned[i] += mass * (q[j] * w[l] - q[l] * w[j]);
        }
        p.setParticle(slot, com[0] + q[0], com[1] + q[1], com[2] + q[2], cv[0] + w[0], cv[1] + w[1], cv[2] + w[2],
          star.colorTemp, mass, PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL);
        p.donor[slot] = 0;
        this.tidal.push(slot);
        emitted++;
      }
      shed += mass * emitted;
      star.mass -= mass * emitted;
    }

    const [keep, gone] = a.mass >= b.mass ? [a, b] : [b, a];
    const M = total - shed;
    const offset = moment.map((m) => -m / M), drift = momentum.map((m) => -m / M);
    const spin = [0, 1, 2].map((i) => {
      const j = (i + 1) % 3, l = (i + 2) % 3;
      return orbit[i] - turned[i] - M * (offset[j] * drift[l] - offset[l] * drift[j]) +
        (a.angularMomentum?.[i] ?? 0) + (b.angularMomentum?.[i] ?? 0);
    }) as [number, number, number];
    keep.posX = com[0] + offset[0];
    keep.posY = com[1] + offset[1];
    keep.posZ = com[2] + offset[2];
    keep.velX = cv[0] + drift[0];
    keep.velY = cv[1] + drift[1];
    keep.velZ = cv[2] + drift[2];
    keep.radius = radius;
    keep.mass = M;
    keep.angularMomentum = spin;
    keep.colorTemp = mainSequenceTemperature(M);
    gone.active = false;
    gone.mass = 0;
    this.energyInitialized = false;
  }

  private computeMassiveAccelerations(): void {
    const bodies = this.bodies;
    const n = bodies.length;
    const G = this.config.G;
    const eps2 = this.config.softening * this.config.softening;

    for (let i = 0; i < n; i++) {
      const b = bodies[i];
      b.accX = 0;
      b.accY = 0;
      b.accZ = 0;
    }

    // Pairwise symmetric O(N^2) so F_ij = -F_ji to machine precision
    for (let i = 0; i < n; i++) {
      const bi = bodies[i];
      if (!bi.active) continue;
      for (let j = i + 1; j < n; j++) {
        const bj = bodies[j];
        if (!bj.active) continue;

        const dx = bj.posX - bi.posX;
        const dy = bj.posY - bi.posY;
        const dz = bj.posZ - bi.posZ;

        const r2 = dx * dx + dy * dy + dz * dz + eps2;
        const invR = 1 / Math.sqrt(r2);
        const invR3 = invR * invR * invR;
        // A hole pulls a star or planet by the same law as it pulls gas, so
        // debris keeps the orbit of the body it was torn from.
        const hi = bi.kind === 'black_hole', hj = bj.kind === 'black_hole';
        const gInvR3 = hi !== hj && this.config.usePaczynskiWiita
          ? holePull(G, hi ? bi.radius : bj.radius, Math.sqrt(dx * dx + dy * dy + dz * dz))
          : G * invR3;

        const mi = bi.mass;
        const mj = bj.mass;

        bi.accX += dx * mj * gInvR3;
        bi.accY += dy * mj * gInvR3;
        bi.accZ += dz * mj * gInvR3;

        bj.accX -= dx * mi * gInvR3;
        bj.accY -= dy * mi * gInvR3;
        bj.accZ -= dz * mi * gInvR3;
      }
    }
  }

  private kickGas(interval: number): void {
    const p = this.particles;
    const gas = this.gas;
    for (let i = 0; i < p.count; i++) {
      if (!(p.flags[i] & PARTICLE_FLAG_ALIVE)) continue;
      p.velX[i] += interval * gas.ax[i];
      p.velY[i] += interval * gas.ay[i];
      p.velZ[i] += interval * gas.az[i];
    }
  }

  /** Fast part of the split force. Evaluate each gas/body pair only once. */
  private computeParticleAccelerations(halfDt = 0): void {
    const p = this.particles;
    if (!p.count) return;
    const { G, softening, usePaczynskiWiita, absorptionRadiusMul } = this.config;
    const eps2 = softening * softening;
    const { count, flags, donor, posX, posY, posZ, accX, accY, accZ, mass, velX, velY, velZ } = p;
    accX.fill(0, 0, count);
    accY.fill(0, 0, count);
    accZ.fill(0, 0, count);
    for (let j = 0; j < this.bodies.length; j++) {
      const b = this.bodies[j];
      if (!b.active) continue;
      const isBH = b.kind === 'black_hole';
      const rs = isBH && usePaczynskiWiita ? b.radius : 0;
      const capture2 = isBH ? captureRadius(b.radius, absorptionRadiusMul) ** 2 : 0;
      const surface2 = isBH ? 0 : b.radius * b.radius;
      const x = b.posX, y = b.posY, z = b.posZ, m = b.mass;
      let ax = 0, ay = 0, az = 0;
      for (let i = 0; i < count; i++) {
        if (!(flags[i] & PARTICLE_FLAG_ALIVE)) continue;
        // Torn-off matter has left its star for good. The model has no gas
        // pressure, so the star's pull would only drag shed parcels back
        // through it and fling them out with an energy the hole never gave.
        if (!isBH && flags[i] & PARTICLE_FLAG_TIDAL && donor[i] === b.id) continue;
        const dx = x - posX[i], dy = y - posY[i], dz = z - posZ[i];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 <= capture2) continue;
        let kernel: number;
        if (rs > 0) {
          kernel = holePull(G, rs, Math.sqrt(d2));
        } else {
          // Uniform-density stellar interior avoids a point singularity.
          const inv = 1 / Math.sqrt(Math.max(d2, surface2) + eps2);
          kernel = G * inv * inv * inv;
        }
        const pull = m * kernel;
        accX[i] += dx * pull;
        accY[i] += dy * pull;
        accZ[i] += dz * pull;
        // Supplied gas is made of test particles: it does not pull a body back.
        const recoil = donor[i] === SUPPLIED_GAS ? 0 : mass[i] * kernel;
        ax -= dx * recoil;
        ay -= dy * recoil;
        az -= dz * recoil;
      }
      this.recoil[3*j] = ax;
      this.recoil[3*j+1] = ay;
      this.recoil[3*j+2] = az;
      b.accX += ax;
      b.accY += ay;
      b.accZ += az;
    }
    if (!halfDt) return;
    for (let i = 0; i < count; i++) {
      velX[i] += accX[i] * halfDt;
      velY[i] += accY[i] * halfDt;
      velZ[i] += accZ[i] * halfDt;
    }
  }

  /** A body that will never return to the scene. */
  goneForGood(b: MassiveBody) {
    this.system.fresh = false;
    return this.leftForGood(b.posX, b.posY, b.posZ, b.velX, b.velY, b.velZ, b);
  }

  /** Outside the scene and unbound: it never comes back. Nothing is ever turned back. */
  private leftForGood(x: number, y: number, z: number, vx: number, vy: number, vz: number, own?: MassiveBody) {
    return x * x + y * y + z * z >= SCENE_RADIUS ** 2 && this.unbound(x, y, z, vx, vy, vz, own);
  }

  /**
   * Moving away with escape energy, both about the centre of mass of everything
   * in the scene and relative to every body that could hold it.
   */
  private unbound(x: number, y: number, z: number, vx: number, vy: number, vz: number, own?: MassiveBody) {
    const s = this.systemNow();
    const m = own?.mass ?? 0;
    const rest = s.mass - m;
    // A body that is the whole system has nothing to escape from.
    if (rest <= s.mass * 1e-9) return false;
    const dx = x - s.x, dy = y - s.y, dz = z - s.z;
    const ux = vx - s.vx, uy = vy - s.vy, uz = vz - s.vz;
    // Two bodies about their common centre: v²/2 > G (M − m)³ / (M² r).
    const pull = this.config.G * rest ** 3 / (s.mass ** 2 * Math.hypot(dx, dy, dz));
    if (dx * ux + dy * uy + dz * uz <= 0 || ux * ux + uy * uy + uz * uz <= 2 * pull) return false;
    return !this.bodies.some((o) => {
      if (!o.active || o === own) return false;
      const wx = vx - o.velX, wy = vy - o.velY, wz = vz - o.velZ;
      const d = Math.hypot(x - o.posX, y - o.posY, z - o.posZ);
      // The same law as the motion: Paczynski-Wiita between a hole and anything else.
      const hole = o.kind === 'black_hole', G = this.config.G;
      const depth = this.config.usePaczynskiWiita && hole !== (own?.kind === 'black_hole')
        ? -holePotential(G, o.radius, d) : G / d;
      return wx * wx + wy * wy + wz * wz <= 2 * (o.mass + m) * depth;
    });
  }

  /** Mass, centre and mean velocity of bodies and gas; summed only when something is outside. */
  private systemNow() {
    const s = this.system;
    if (s.fresh) return s;
    s.fresh = true;
    s.mass = s.x = s.y = s.z = s.vx = s.vy = s.vz = 0;
    const add = (m: number, x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
      s.mass += m;
      s.x += m * x; s.y += m * y; s.z += m * z;
      s.vx += m * vx; s.vy += m * vy; s.vz += m * vz;
    };
    for (const b of this.bodies) {
      if (b.active) add(b.mass, b.posX, b.posY, b.posZ, b.velX, b.velY, b.velZ);
    }
    const p = this.particles;
    for (let i = 0; i < p.count; i++) {
      if (p.flags[i] & PARTICLE_FLAG_ALIVE) {
        add(p.mass[i], p.posX[i], p.posY[i], p.posZ[i], p.velX[i], p.velY[i], p.velZ[i]);
      }
    }
    const inverse = s.mass > 0 ? 1 / s.mass : 0;
    s.x *= inverse; s.y *= inverse; s.z *= inverse;
    s.vx *= inverse; s.vy *= inverse; s.vz *= inverse;
    return s;
  }

  /** Mass and momentum of a parcel pass to the body that it falls on. */
  private gain(b: MassiveBody, mass: number, vx: number, vy: number, vz: number): void {
    const nextMass = b.mass + mass;
    b.velX = (b.velX * b.mass + vx * mass) / nextMass;
    b.velY = (b.velY * b.mass + vy * mass) / nextMass;
    b.velZ = (b.velZ * b.mass + vz * mass) / nextMass;
    // Same mean density, as for the gas a star loses. A hole gets its radius from `accrete`.
    b.radius *= Math.cbrt(nextMass / b.mass);
    b.mass = nextMass;
  }

  private accrete(bh: MassiveBody, mass: number, vx: number, vy: number, vz: number, weigh = true): void {
    if (weigh) {
      this.gain(bh, mass, vx, vy, vz);
      bh.radius = schwarzschildRadius(bh.mass, this.config.G, this.config.c);
    }
    bh.flareEnergy = Math.min(3, bh.flareEnergy + 80 * mass);
    bh.absorbedCount++;
    this.absorbedTotal++;
  }

  /** Gas falls into a hole: the hole gains it and its inflow, which powers the jet, counts it. */
  private swallowGas(bh: MassiveBody, mass: number, vx: number, vy: number, vz: number, weigh = true): void {
    this.accrete(bh, mass, vx, vy, vz, weigh);
    this.feedJet(bh, mass);
  }

  /**
   * Gas of the graphics card that fell into a hole: the weighed part gives the hole mass and
   * momentum, all of it flares and feeds the jet. A hole that has merged since passes it to the heaviest.
   */
  gasFell(holeId: number, mass: number, weighed: number, px: number, py: number, pz: number): void {
    const holes = this.bodies.filter((b) => b.active && b.kind === 'black_hole');
    const bh = holes.find((b) => b.id === holeId) ?? holes.sort((a, b) => b.mass - a.mass)[0];
    if (!bh) return;
    if (weighed > 0) {
      this.gain(bh, weighed, px / weighed, py / weighed, pz / weighed);
      bh.radius = schwarzschildRadius(bh.mass, this.config.G, this.config.c);
    }
    if (this.sleptHoles && this.diskParcelMass) {
      // The engine did not see this gas fall: the mass that does not weigh is counted here in parcels.
      this.sleptFallen += mass - weighed;
      const parcels = Math.floor(this.sleptFallen / this.diskParcelMass + 1e-6);
      this.sleptFallen -= parcels * this.diskParcelMass;
      bh.absorbedCount += parcels;
      this.absorbedTotal += parcels;
    }
    bh.flareEnergy = Math.min(3, bh.flareEnergy + 80 * mass);
    this.feedJet(bh, mass);
  }

  private feedJet(bh: MassiveBody, mass: number): void {
    let fed = this.inflow.get(bh.id);
    if (!fed) this.inflow.set(bh.id, fed = { eaten: 0, rate: 0 });
    fed.eaten += mass;
  }

  /** Jet power of a hole: its spin energy tapped by the gas that falls in now. No inflow, no jet. */
  jetPower(holeId: number): number {
    const bh = this.bodies.find((b) => b.id === holeId && b.active && b.kind === 'black_hole');
    if (!bh) return 0;
    // The disk's own flow reaches the hole later than the first parcels cross the horizon.
    const rate = Math.max(this.inflow.get(holeId)?.rate ?? 0, this.diskInflow(bh));
    return jetEfficiency(bh.spin) * rate * this.config.c ** 2;
  }

  /**
   * Steady inflow of a lone hole's disk, dM/dt = 3 pi nu Sigma (Pringle 1981): the mass between
   * 3 rs and 6 rs times the viscous drift v_r = 1.5 alpha (H/r)^2 v_K that viscousDrag applies,
   * over the width of that ring. With two or more holes the gas solver owns the disks.
   */
  private diskInflow(bh: MassiveBody): number {
    // A pass over all parcels costs about 1 ms at 25,000: measured again after 30 steps.
    const last = this.diskRate.get(bh.id);
    if (last && this.stepCount - last.step < 30) return last.rate;
    const rate = this.measureDiskInflow(bh);
    this.diskRate.set(bh.id, { step: this.stepCount, rate });
    return rate;
  }

  private measureDiskInflow(bh: MassiveBody): number {
    const { viscosityAlpha, G, c, usePaczynskiWiita } = this.config;
    if (viscosityAlpha <= 0 || this.bodies.some((b) => b !== bh && b.active && b.kind === 'black_hole')) return 0;
    const p = this.particles, inner = 3 * bh.radius, outer = 2 * inner;
    let flux = 0;
    for (let i = 0; i < p.count; i++) {
      if (!(p.flags[i] & PARTICLE_FLAG_ALIVE)) continue;
      const r = Math.hypot(p.posX[i] - bh.posX, p.posY[i] - bh.posY, p.posZ[i] - bh.posZ);
      if (r < inner || r >= outer) continue;
      flux += p.mass[i] * circularOrbitalSpeed(bh.mass, r, G, c, usePaczynskiWiita, true);
    }
    return 1.5 * viscosityAlpha * DISK_ASPECT ** 2 * flux / inner;
  }


  /** True while the engine leaves the test gas to the card (gasAsleep.law.test.ts). */
  get gasAsleep(): boolean {
    return this.sleptHoles !== null;
  }

  /**
   * Where the card draws the gas of two or more holes and of nothing else, no one sees or feels the
   * engine's copy of the test gas: it is not stepped. A star, a planet or torn gas can take it, so
   * with one of them the engine steps everything.
   */
  private sleepOrWake(): void {
    const bodies = this.bodies.filter((b) => b.active);
    const sleep = this.cardGas && bodies.length >= 2 && !this.tidal.length && bodies.every((b) => b.kind === 'black_hole');
    if (!sleep) return this.wakeGas();
    if (this.sleptHoles) return;
    this.flushBulkDrift();
    this.sleptHoles = bodies.map((b) => ({ ...b }));
    const p = this.particles;
    for (let i = 0; i < p.count; i++) {
      if (p.flags[i] !== PARTICLE_FLAG_ALIVE || p.donor[i] !== SUPPLIED_GAS) continue;
      p.flags[i] = PARTICLE_FLAG_ASLEEP;
      // The kick loop runs over every slot: a sleeping parcel must have none left.
      p.accX[i] = p.accY[i] = p.accZ[i] = 0;
    }
  }

  /**
   * Give the sleeping test gas back: gas inside a hole's region moves with that hole, the rest
   * with the pair's common centre.
   */
  wakeGas(): void {
    const slept = this.sleptHoles;
    if (!slept) return;
    this.sleptHoles = null;
    const holes = this.bodies.filter((b) => b.active && b.kind === 'black_hole').sort((a, b) => b.mass - a.mass);
    // A hole that merged away left its gas to the heaviest one.
    const now = slept.map((then) => holes.find((b) => b.id === then.id) ?? holes[0]);
    const pairThen = barycentre(slept), pairNow = barycentre([...new Set(now.filter(Boolean))]);
    const p = this.particles;
    for (let i = 0; i < p.count; i++) {
      if (p.flags[i] !== PARTICLE_FLAG_ASLEEP) continue;
      p.flags[i] = PARTICLE_FLAG_ALIVE;
      const owner = hillOwner(slept, p.posX[i], p.posY[i], p.posZ[i]);
      const from = owner < 0 ? pairThen : slept[owner], to = owner < 0 ? pairNow : now[owner];
      if (!to) continue;
      p.posX[i] += to.posX - from.posX;
      p.posY[i] += to.posY - from.posY;
      p.posZ[i] += to.posZ - from.posZ;
      p.velX[i] += to.velX - from.velX;
      p.velY[i] += to.velY - from.velY;
      p.velZ[i] += to.velZ - from.velZ;
    }
    p.density.fill(-1);
  }

  /** Finish pending inertial motion before an input changes the state. */
  flushBulkDrift(): void {
    this.system.fresh = false;
    const dt = this.bulkElapsed;
    if (!dt) return;
    const { count, flags, posX, posY, posZ, velX, velY, velZ, age } = this.particles;
    for (let i = 0; i < count; i++) {
      if (!(flags[i] & PARTICLE_FLAG_ALIVE) || flags[i] & PARTICLE_FLAG_TIDAL) continue;
      const x = posX[i] + dt * velX[i], y = posY[i] + dt * velY[i], z = posZ[i] + dt * velZ[i];
      posX[i] = x; posY[i] = y; posZ[i] = z;
      age[i] += dt;
      if (this.leftForGood(x, y, z, velX[i], velY[i], velZ[i])) this.particles.kill(i);
    }
    this.bulkElapsed = 0;
  }

  private driftAndCapture(dt: number, halfDt: number, endPair: boolean): void {
    const p = this.particles;
    const { count, flags, posX, posY, posZ, velX, velY, velZ, accX, accY, accZ } = p;
    const { absorptionRadiusMul, enableAccretionFeed } = this.config;
    const holes = this.holes;
    holes.length = 0;
    const solids: MassiveBody[] = [];
    for (const b of this.bodies) {
      if (!b.active) continue;
      if (b.kind === 'black_hole') holes.push(b);
      else solids.push(b);
    }
    // The common ring exists around exactly two holes, while the external supply is on.
    const ring = enableAccretionFeed && this.ringSupply && holes.length === 2 ? holes : null;
    let centreX = 0, centreZ = 0, escape2 = Infinity;
    if (ring) {
      const [one, two] = ring, total = one.mass + two.mass;
      centreX = (one.posX * one.mass + two.posX * two.mass) / total;
      centreZ = (one.posZ * one.mass + two.posZ * two.mass) / total;
      escape2 = (RING_ESCAPE_RADIUS * this.ringSupply) ** 2;
    }
    // Between force samples only the tidal stream needs capture checks.
    // Bulk velocities are constant while the pair kick is pending. Integrate
    // the full drift at the next sample or flush it before an external impulse.
    this.bulkElapsed += dt;
    if (halfDt) {
      for (let i = 0; i < count; i++) {
        velX[i] += accX[i] * halfDt;
        velY[i] += accY[i] * halfDt;
        velZ[i] += accZ[i] * halfDt;
      }
    }
    const heat = this.pairStride > 1 ? endPair : ((this.stepCount + 1) & 3) === 0;
    const blend = Math.min(1, dt * 6 * Math.max(1, this.pairStride / 4));
    const n = endPair ? count : this.tidal.length;
    let survivingTides = 0;
    const viscosity = this.config.viscosityAlpha;
    const dragDt = dt * (this.pairStride > 1 ? this.pairStride : 4);
    for (let k = 0; k < n; k++) {
      const i = endPair ? k : this.tidal[k];
      if (!(flags[i] & PARTICLE_FLAG_ALIVE)) continue;
      const isTidal = flags[i] & PARTICLE_FLAG_TIDAL;
      const drift = isTidal ? dt : this.bulkElapsed;
      let vx = velX[i];
      let vy = velY[i];
      let vz = velZ[i];
      let x = posX[i] + drift * vx;
      let y = posY[i] + drift * vy;
      let z = posZ[i] + drift * vz;
      posX[i] = x;
      posY[i] = y;
      posZ[i] = z;
      p.age[i] += drift;
      if (this.leftForGood(x, y, z, vx, vy, vz)) {
        p.kill(i);
        continue;
      }
      let proximity = 0;
      let owner: MassiveBody | null = null;
      let pull = 0;
      let swallowed = false;
      for (let j = 0; j < holes.length; j++) {
        const bh = holes[j];
        const dx = x - bh.posX, dy = y - bh.posY, dz = z - bh.posZ;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (heat && bh.mass / d2 > pull) { pull = bh.mass / d2; owner = bh; }
        const limit = captureRadius(bh.radius, absorptionRadiusMul);
        if (d2 <= limit * limit) {
          const pm = p.mass[i];
          // Supplied ring gas is made of test particles (ringSupply.law.test.ts): an endless supply
          // with weight would grow the holes and change their orbit.
          if (this.cardGas && !isTidal) {
            // The card counts this gas (gasFell); here only the tally of parcels goes on.
            bh.absorbedCount++;
            this.absorbedTotal++;
          } else {
            this.swallowGas(bh, pm, vx, vy, vz, isTidal !== 0 || p.donor[i] !== SUPPLIED_GAS);
          }
          swallowed = true;
          if (ring && !isTidal) {
            this.respawnInRing(i, ring[0], ring[1]);
          } else if (enableAccretionFeed && !(flags[i] & PARTICLE_FLAG_TIDAL)) {
            this.respawnInAccretionStream(i, bh);
          } else {
            p.kill(i);
          }
          break;
        }
        if (heat) proximity = Math.max(proximity, bh.radius / Math.sqrt(d2));
      }
      if (ring && !swallowed && !isTidal && (x - centreX) ** 2 + (z - centreZ) ** 2 > escape2) {
        this.respawnInRing(i, ring[0], ring[1]);
        continue;
      }
      // Gas that meets the surface of a star or planet stays there. Gas torn off by a hole
      // starts on its own star (the donor), so that star does not take it back; gas that
      // overflows a lobe has no donor mark and can fall back.
      for (let j = 0; j < solids.length && !swallowed && (flags[i] & PARTICLE_FLAG_ALIVE); j++) {
        const b = solids[j];
        if (isTidal && p.donor[i] === b.id) continue;
        const dx = x - b.posX, dy = y - b.posY, dz = z - b.posZ;
        if (dx * dx + dy * dy + dz * dz >= b.radius * b.radius) continue;
        this.gain(b, p.donor[i] === SUPPLIED_GAS ? 0 : p.mass[i], vx, vy, vz);
        p.kill(i);
        owner = null;
      }
      if (owner && viscosity > 0 && (flags[i] & PARTICLE_FLAG_ALIVE)) this.viscousDrag(i, owner, holes, dragDt);
      // A captured slot can be reused for a new tip in this very step.
      if (isTidal && (flags[i] & PARTICLE_FLAG_ALIVE)) this.tidal[survivingTides++] = i;
      if (heat && p.age[i] > 0 && (flags[i] & PARTICLE_FLAG_ALIVE)) {
        const target = (2800 + proximity * 18000 + (vx * vx + vy * vy + vz * vz) * 450) * p.squeeze[i];
        p.temp[i] += (Math.min(22000, target) - p.temp[i]) * blend;
      }
    }
    this.tidal.length = survivingTides;
    if (endPair) this.bulkElapsed = 0;
  }

  /**
   * The donor's transfer does not wait for a capture: drained gas comes back while the supply is on,
   * up to the scene's parcel count.
   */
  private supplyFromDonor(dt: number): void {
    const p = this.particles, holes = this.holes;
    const full = Math.min(this.targetParticleCount, Math.floor(DISK_ROOM * p.capacity));
    // Torn gas is not disk gas: it must not stand in for what the donor still owes the disk.
    const missing = full - (p.aliveCount - this.tidal.length);
    if (!this.config.enableAccretionFeed || !holes.length || missing <= 0 || !this.diskParcelMass) {
      this.donorDue = 0;
      return;
    }
    this.donorDue = Math.min(missing, this.donorDue + DONOR_RATE * this.targetParticleCount * dt);
    const ring = this.ringSupply && holes.length === 2;
    const heaviest = holes.reduce((a, b) => (b.mass > a.mass ? b : a));
    if (this.donorDue < 1) return;
    for (; this.donorDue >= 1; this.donorDue--) {
      const slot = p.acquireSlot(p.capacity);
      if (p.flags[slot]) break; // taken, asleep included
      p.setParticle(slot, 0, 0, 0, 0, 0, 0, 0, this.diskParcelMass);
      if (ring) this.respawnInRing(slot, holes[0], holes[1]);
      else this.respawnInAccretionStream(slot, heaviest);
    }
  }

  /**
   * α-viscosity: torques remove angular momentum, so gas drifts inward at
   * v_r = 1.5 α (H/r)² v_K. Only gas inside its hole's Hill sphere is disk gas.
   */
  private viscousDrag(i: number, bh: MassiveBody, holes: MassiveBody[], dt: number): void {
    const p = this.particles;
    const rx = p.posX[i] - bh.posX, ry = p.posY[i] - bh.posY, rz = p.posZ[i] - bh.posZ;
    const r = Math.hypot(rx, ry, rz);
    for (const other of holes) {
      if (other !== bh && r > 0.5 * Math.hypot(other.posX - bh.posX, other.posY - bh.posY, other.posZ - bh.posZ)) return;
    }
    const vx = p.velX[i] - bh.velX, vy = p.velY[i] - bh.velY, vz = p.velZ[i] - bh.velZ;
    const radial = (vx * rx + vy * ry + vz * rz) / (r * r);
    const tx = vx - radial * rx, ty = vy - radial * ry, tz = vz - radial * rz;
    // dl/dt = l v_r / (2r) for a Keplerian orbit.
    const aspect = holes.length > 1 ? PAIR_DISK_ASPECT : DISK_ASPECT;
    const k = dragShare(this.config.viscosityAlpha, aspect, Math.hypot(tx, ty, tz), dt, r);
    p.velX[i] -= k * tx;
    p.velY[i] -= k * ty;
    p.velZ[i] -= k * tz;
    // The hole takes the reaction, so linear momentum is conserved.
    const share = p.donor[i] === SUPPLIED_GAS ? 0 : (k * p.mass[i]) / bh.mass;
    bh.velX += share * tx;
    bh.velY += share * ty;
    bh.velZ += share * tz;
  }

  /** Change the total gas mass. Self-gravity and capture follow from it, except for test gas
   *  (the external supply and the gas of a pair scene), where only the jet and flares follow. */
  scaleGasMass(factor: number): void {
    const { count, mass } = this.particles;
    if (!(factor > 0) || factor === 1) return;
    for (let i = 0; i < count; i++) mass[i] *= factor;
    this.diskParcelMass *= factor;
    this.gasScale *= factor;
    for (const [id, rho] of this.donorDensity) this.donorDensity.set(id, rho * factor);
    // New masses are not a compression: the next pass measures the density afresh.
    this.particles.density.fill(-1);
  }

  /**
   * Change the gas resolution of the running scene. The total gas mass stays.
   * A new parcel copies an existing one at another phase of the same orbit, so
   * the disk keeps its shape and nothing restarts.
   */
  resizeGas(target: number): void {
    this.wakeGas();
    this.flushBulkDrift();
    const p = this.particles;
    const goal = Math.max(1, Math.min(p.capacity, Math.floor(target)));
    // The same gas in more parcels: each one lighter.
    this.diskParcelMass *= this.targetParticleCount / goal;
    this.targetParticleCount = goal;
    const gas: number[] = [];
    for (let i = 0; i < p.count; i++) {
      if (p.flags[i] === PARTICLE_FLAG_ALIVE) gas.push(i);
    }
    const n = gas.length;
    if (!n || goal === n) return;
    if (goal < n) {
      let total = 0, kept = 0;
      const survivors: number[] = [];
      for (let k = 0; k < n; k++) {
        const i = gas[k];
        total += p.mass[i];
        if (Math.floor(((k + 1) * goal) / n) > Math.floor((k * goal) / n)) {
          survivors.push(i);
          kept += p.mass[i];
        } else p.kill(i);
      }
      // Parcels differ in mass, so scale by what is really left.
      for (const i of survivors) p.mass[i] *= total / kept;
    } else {
      const add = Math.min(goal - n, p.capacity - p.aliveCount);
      let total = 0, copied = 0;
      for (const i of gas) total += p.mass[i];
      for (let k = 0; k < add; k++) copied += p.mass[gas[k % n]];
      for (const i of gas) p.mass[i] *= total / (total + copied);
      for (let k = 0; k < add; k++) {
        const slot = p.acquireSlot(p.capacity);
        if (p.flags[slot]) break; // taken, asleep included
        this.copyAlongOrbit(gas[k % n], slot);
      }
    }
    this.initializeState();
  }

  /** Rotate a parcel about the axis it orbits and put the copy into `slot`. */
  private copyAlongOrbit(from: number, slot: number): void {
    const p = this.particles;
    const holes = this.bodies.filter((b) => b.active && b.kind === 'black_hole');
    // Gas outside every Hill sphere orbits the pair, not one hole.
    const j = hillOwner(holes, p.posX[from], p.posY[from], p.posZ[from]);
    const frame = j < 0 ? barycentre(holes) : holes[j];
    const c = { x: frame.posX, y: frame.posY, z: frame.posZ, vx: frame.velX, vy: frame.velY, vz: frame.velZ,
      nx: j < 0 ? 0 : holes[j].diskNormalX, ny: j < 0 ? 1 : holes[j].diskNormalY, nz: j < 0 ? 0 : holes[j].diskNormalZ };
    const angle = this.rng() * 2 * Math.PI;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const turn = (x: number, y: number, z: number): [number, number, number] => {
      const dot = (x * c.nx + y * c.ny + z * c.nz) * (1 - cos);
      return [
        x * cos + (c.ny * z - c.nz * y) * sin + c.nx * dot,
        y * cos + (c.nz * x - c.nx * z) * sin + c.ny * dot,
        z * cos + (c.nx * y - c.ny * x) * sin + c.nz * dot,
      ];
    };
    const [x, y, z] = turn(p.posX[from] - c.x, p.posY[from] - c.y, p.posZ[from] - c.z);
    const [vx, vy, vz] = turn(p.velX[from] - c.vx, p.velY[from] - c.vy, p.velZ[from] - c.vz);
    p.setParticle(slot, c.x + x, c.y + y, c.z + z, c.vx + vx, c.vy + vy, c.vz + vz,
      p.temp[from], p.mass[from]);
    p.age[slot] = p.age[from];
    p.donor[slot] = p.donor[from];
  }

  /**
   * Supply of the common ring: a circle about the pair's centre of mass at the Keplerian speed of
   * both masses, in the ring's plane. Gravity alone then shapes the streams.
   */
  private respawnInRing(index: number, one: MassiveBody, two: MassiveBody): void {
    const total = one.mass + two.mass;
    const mean = (a: number, b: number) => (a * one.mass + b * two.mass) / total;
    const dx = two.posX - one.posX, dz = two.posZ - one.posZ;
    const r = RING_SUPPLY_RADIUS * Math.min(this.ringSupply, Math.hypot(dx, dz));
    const turn = Math.sign(dx * (two.velZ - one.velZ) - dz * (two.velX - one.velX)) || 1;
    const angle = this.rng() * Math.PI * 2, height = (this.rng() - 0.5) * 0.04 * r;
    const ca = Math.cos(angle), sa = Math.sin(angle), speed = turn * Math.sqrt((this.config.G * total) / r);
    const p = this.particles;
    this.suppliedMass += p.mass[index];
    this.placeSupplied(index,
      mean(one.posX, two.posX) + r * ca, mean(one.posY, two.posY) + height, mean(one.posZ, two.posZ) + r * sa,
      mean(one.velX, two.velX) - speed * sa, mean(one.velY, two.velY), mean(one.velZ, two.velZ) + speed * ca);
    p.donor[index] = SUPPLIED_GAS;
  }

  /** The slot now holds new gas: nothing was measured on it yet. */
  private placeSupplied(index: number, x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    const p = this.particles;
    p.posX[index] = x; p.posY[index] = y; p.posZ[index] = z;
    p.velX[index] = vx; p.velY[index] = vy; p.velZ[index] = vz;
    p.accX[index] = 0; p.accY[index] = 0; p.accZ[index] = 0;
    p.temp[index] = 3600 + this.rng() * 1400;
    p.density[index] = -1;
    p.compression[index] = 1;
    p.squeeze[index] = 1;
    p.donor[index] = 0;
    p.age[index] = 0;
    p.flags[index] = PARTICLE_FLAG_ALIVE;
  }

  private respawnInAccretionStream(index: number, bh: MassiveBody): void {
    const rs = Math.max(bh.radius, 0.5);
    const rMin = rs * Math.max(bh.diskOuterMul * 0.72, 6.0);
    const rMax = rs * Math.max(bh.diskOuterMul * 1.15, 12.0);
    const r = rMin + this.rng() * (rMax - rMin);
    const angle = this.rng() * Math.PI * 2;
    const height = (this.rng() - 0.5) * rs * 0.55;

    const nx = bh.diskNormalX;
    const ny = bh.diskNormalY;
    const nz = bh.diskNormalZ;
    const ux = Math.abs(ny) < 0.9 ? 0 : 1;
    const uy = Math.abs(ny) < 0.9 ? 1 : 0;
    const uz = 0;

    let t1x = uy * nz - uz * ny;
    let t1y = uz * nx - ux * nz;
    let t1z = ux * ny - uy * nx;
    const t1Len = Math.hypot(t1x, t1y, t1z) || 1;
    t1x /= t1Len;
    t1y /= t1Len;
    t1z /= t1Len;

    const t2x = ny * t1z - nz * t1y;
    const t2y = nz * t1x - nx * t1z;
    const t2z = nx * t1y - ny * t1x;

    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const rx = (ca * t1x + sa * t2x) * r + nx * height;
    const ry = (ca * t1y + sa * t2y) * r + ny * height;
    const rz = (ca * t1z + sa * t2z) * r + nz * height;

    const speed = circularOrbitalSpeed(
      bh.mass,
      r,
      this.config.G,
      this.config.c,
      this.config.usePaczynskiWiita,
      true
    );
    const dir = bh.spin >= 0 ? 1 : -1;
    const tx = (-sa * t1x + ca * t2x) * dir;
    const ty = (-sa * t1y + ca * t2y) * dir;
    const tz = (-sa * t1z + ca * t2z) * dir;

    const p = this.particles;
    this.suppliedMass += p.mass[index];
    const jitter = () => 0.97 + this.rng() * 0.06;
    this.placeSupplied(index, bh.posX + rx, bh.posY + ry, bh.posZ + rz,
      bh.velX + tx * speed * jitter(), bh.velY + ty * speed * jitter(), bh.velZ + tz * speed * jitter());
    // Test particles, as in the ring supply: an endless supply with weight would grow the hole.
    p.donor[index] = SUPPLIED_GAS;
  }

  /**
   * Stretch along the strongest radial tide. Compare 2GM/r³ to the star's
   * restoring frequency squared Gm/R³. This is a bounded equilibrium model,
   * not a fluid solver. The renderer compresses both short axes by 1/√stretch.
   */
  tidalField(star: MassiveBody): TidalField | null {
    if (!this.config.enableTidalDisruption || !star.active || star.kind === 'black_hole' ||
        star.mass <= 0 || star.radius <= 0) return null;
    const G = this.config.G;
    if (G <= 0) return null;
    let field: TidalField | null = null;
    for (const bh of this.bodies) {
      if (!bh.active || bh === star || bh.mass <= 0) continue;
      const dx = bh.posX - star.posX;
      const dy = bh.posY - star.posY;
      const dz = bh.posZ - star.posZ;
      const distance = Math.hypot(dx, dy, dz);
      if (distance <= bh.radius || distance === 0) continue;
      const gradient = 2 * G * bh.mass / distance ** 3;
      // A hole strips at the fluid Roche limit, a star at the donor's Roche lobe (Eggleton 1983).
      const roche = bh.kind === 'black_hole'
        ? 2.44 * star.radius * Math.cbrt(bh.mass / star.mass)
        : star.radius / rocheLobe(star.mass / bh.mass);
      if (bh.kind !== 'black_hole') {
        // A lobe exists only for a bound pair, and another star takes the gas only when the
        // donor fills that lobe and no hole is already stripping it.
        const v2 = (bh.velX - star.velX) ** 2 + (bh.velY - star.velY) ** 2 + (bh.velZ - star.velZ) ** 2;
        if (distance >= roche || v2 / 2 >= G * (star.mass + bh.mass) / distance) continue;
        if (field && (field.source.kind !== 'black_hole' ? roche / distance <= field.roche / field.distance
          : field.distance < field.roche)) continue;
      } else if (field) {
        if (field.source.kind !== 'black_hole' && distance >= roche) continue;
        if (field.source.kind === 'black_hole' && gradient <= field.gradient) continue;
      }
      const restoring = G * star.mass / star.radius ** 3;
      field = {
        source: bh,
        x: dx / distance, y: dy / distance, z: dz / distance,
        // A whole star is at most as long as at Roche contact; past that it sheds and breaks up.
        stretch: Math.min(CONTACT_STRETCH, 1 / Math.max(0.4, 1 - gradient / restoring)),
        distance,
        roche,
        gradient,
      };
    }
    return field;
  }

  /**
   * Reads only the parcels of the break-up: those shed before it lie apart at the tips and
   * are not the ball the law starts from. The grid holds mass per cell.
   */
  private measureDonors(): void {
    const { density, mass, donor } = this.particles;
    for (const [id, slots] of this.unmeasured) {
      let sum = 0, weight = 0;
      for (const i of slots) {
        if (donor[i] !== id || !(density[i] > 0)) continue;
        // The mean of rho^(2/3), the column: the drawn mass of the fresh debris is then its own.
        sum += Math.cbrt(density[i]) ** 2 * mass[i];
        weight += mass[i];
      }
      if (!weight) continue;
      this.donorDensity.set(id, (sum / weight) ** 1.5 / DENSITY_CELL ** 3);
      this.unmeasured.delete(id);
    }
  }

  private processTidalDisruption(dt: number): void {
    const p = this.particles;
    for (const star of this.bodies) {
      const tide = this.tidalField(star);
      if (!tide || tide.distance >= tide.roche) continue;
      // Approximate overflow on a stellar dynamical time. Inside the tidal
      // radius R (M/m)^(1/3) no equilibrium remnant remains (Rees 1988).
      const dynamicalTime = Math.sqrt(star.radius ** 3 / (this.config.G * star.mass));
      const overflow = 1 - tide.distance / tide.roche;
      const disrupted = tide.gradient * dynamicalTime ** 2 >= 2;
      const pairs = Math.min(disrupted ? DISRUPTION_PAIRS : 1, Math.floor((p.capacity - p.aliveCount) / 2));
      if (pairs === 0) continue;
      const fraction = disrupted ? 1 : Math.min(1, overflow ** 2 * dt / dynamicalTime);
      // A lobe overflows through its inner point only; a torn star leaves both ways.
      const sides = !disrupted && tide.source.kind !== 'black_hole' ? [1] : [1, -1];
      // A lobe never empties the star in one step: its recoil needs mass left behind.
      const mass = Math.fround(star.mass * Math.min(fraction, sides.length === 1 ? 0.5 : 1) / (sides.length * pairs));
      if (mass <= 0) continue;
      // A torn star sheds from its surface. An offset of R × stretch gave debris up to
      // five times the hole's potential difference across the star. A lobe overflows at
      // the inner Lagrange point (Lubow & Shu 1975), with the speed of sound.
      const lobe = sides.length === 1;
      const reach = lobe ? Math.max(1.001 * star.radius,
        tide.distance * innerPoint(star.mass, tide.source.mass)) : star.radius;
      const length = reach;
      const leg = Math.hypot(tide.x, tide.z);
      const ux = leg > 0 ? tide.z / leg : 1;
      const uz = leg > 0 ? -tide.x / leg : 0;
      // A star that overflows its lobe turns with the binary (Lubow & Shu 1975): gas at the
      // inner point moves with that rotation, slower than the star's centre around the companion.
      let wx = 0, wy = 0, wz = 0;
      let cx = 0, cy = 0, cz = 0;
      if (lobe) {
        const { source, distance, x, y, z } = tide;
        const vx = star.velX - source.velX, vy = star.velY - source.velY, vz = star.velZ - source.velZ;
        // omega = (r x v) / d^2, with r from the companion to the star.
        wx = -(y * vz - z * vy) / distance;
        wy = -(z * vx - x * vz) / distance;
        wz = -(x * vy - y * vx) / distance;
        // Sound speed over orbital speed. Algol: about 7 km/s over 240 km/s = 0.03, a value
        // used for every pair because scene units carry no temperature scale. Any small value
        // gives nearly the same stream (Lubow & Shu 1975).
        const sound = 0.03 * Math.hypot(wx, wy, wz) * distance;
        cx = sound * x; cy = sound * y; cz = sound * z;
      }
      let emitted = 0;
      for (; emitted < pairs; emitted++) {
        // Pool recycling can suggest a live slot. Never erase its mass.
        const near = p.acquireSlot(p.capacity);
        const far = sides.length === 2 ? p.acquireSlot(p.capacity) : -1;
        if (near === far || p.flags[near] || (far >= 0 && p.flags[far])) break;
        // Frozen-in release (Stone, Sari & Loeb 2013): a torn-off parcel keeps the
        // velocity of the star, so the energy spread and the stream come from
        // gravity alone. Before breakup, shed pairs at the tips. At disruption
        // cut a uniform sphere into mirrored layers of equal mass.
        // Lobe overflow starts at the inner Lagrange point and adds the sound speed (cx, cy, cz).
        const layer = disrupted ? 2 * Math.sin(Math.asin((emitted + 0.5) / pairs) / 3) : 1;
        const tip = length * layer;
        const angle = disrupted ? this.rng() * 2 * Math.PI : 0;
        const spread = disrupted ? length * Math.sqrt((1 - layer ** 2) * this.rng()) : 0;
        const u = spread * Math.cos(angle), v = spread * Math.sin(angle);
        const sx = tide.x * tip + u * ux + v * tide.y * uz;
        const sy = tide.y * tip + v * (tide.z * ux - tide.x * uz);
        const sz = tide.z * tip + u * uz - v * tide.y * ux;
        this.tidal.push(...(far < 0 ? [near] : [near, far]));
        for (const sign of sides) {
          p.setParticle(
            sign === 1 ? near : far,
            star.posX + sign * sx,
            star.posY + sign * sy,
            star.posZ + sign * sz,
            star.velX + wy * sz - wz * sy + cx,
            star.velY + wz * sx - wx * sz + cy,
            star.velZ + wx * sy - wy * sx + cz,
            // Nothing has heated the gas yet: it leaves at the surface temperature.
            star.colorTemp,
            mass,
            PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL
          );
          // A torn-off parcel is free of its star. Gas in a binary still feels both stars.
          if (!lobe) p.donor[sign === 1 ? near : far] = star.id;
        }
      }
      // Planet gas and gas of a star that only sheds keep their full column.
      if (disrupted && star.kind === 'star' && emitted > 0) {
        this.unmeasured.set(star.id, this.tidal.slice(-2 * emitted));
      }
      if (sides.length === 1 && emitted > 0) {
        // The star recoils: the gas it loses keeps the centre of mass and the momentum.
        const sx = tide.x * length, sy = tide.y * length, sz = tide.z * length;
        const k = mass * emitted / (star.mass - mass * emitted);
        star.posX -= k * sx;
        star.posY -= k * sy;
        star.posZ -= k * sz;
        star.velX -= k * (wy * sz - wz * sy + cx);
        star.velY -= k * (wz * sx - wx * sz + cy);
        star.velZ -= k * (wx * sy - wy * sx + cz);
      }
      if (emitted === pairs && disrupted) {
        star.active = false;
        star.mass = 0;
      } else {
        const lost = sides.length * mass * emitted;
        star.radius *= Math.cbrt(1 - lost / star.mass);
        star.mass -= lost;
      }
    }
  }

  /**
   * Apply a localized kinetic/gravitational impulse to particles within a radius.
   */
  applyImpulse(params: ImpulseParams): number {
    // The gas on the graphics card takes the same push (gasImpulse.law.test.ts).
    if (this.impulses.push({ ...params }) > 64) this.impulses.shift();
    this.wakeGas();
    this.flushBulkDrift();
    const p = this.particles;
    const count = p.count;
    const r2Max = params.radius * params.radius;
    const invR = 1 / Math.max(params.radius, 1e-4);
    let affected = 0;

    const dirLen = Math.hypot(params.dirX ?? 0, params.dirY ?? 0, params.dirZ ?? 0) || 1;
    const dxNorm = (params.dirX ?? 0) / dirLen;
    const dyNorm = (params.dirY ?? 0) / dirLen;
    const dzNorm = (params.dirZ ?? 0) / dirLen;

    const axLen = Math.hypot(params.axisX ?? 0, params.axisY ?? 1, params.axisZ ?? 0) || 1;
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
        const tLen = Math.hypot(tx, ty, tz) || 1;
        p.velX[i] += (tx / tLen) * mag;
        p.velY[i] += (ty / tLen) * mag;
        p.velZ[i] += (tz / tLen) * mag;
      }
      affected++;
    }
    return affected;
  }

  /**
   * Velocity of a thrown body. The drag sets speed in units of the circular
   * orbit: a drag half as long as the distance gives an orbit. A tap gives the
   * prograde circular orbit. Far outside a pair of holes the orbit is around both.
   */
  launchVelocity(x: number, y: number, z: number, dx: number, dy: number, dz: number,
    holeMass = 0, bodyMass = 0): [number, number, number] {
    const holes = this.bodies.filter((b) => b.active && b.kind === 'black_hole');
    const gap = (h: MassiveBody) => Math.hypot(h.posX - x, h.posY - y, h.posZ - z);
    const stars = holeMass > 0 ? [] : this.bodies.filter((b) => b.active && b.kind === 'star' && b.mass > 0);
    const centres = holes.length ? holes : stars;
    if (!centres.length) return [dx * 0.22, dy * 0.22, dz * 0.22];
    const pull = (a: MassiveBody, h: MassiveBody) => (h.mass / gap(h) ** 2 > a.mass / gap(a) ** 2 ? h : a);
    // A star or planet placed inside a star's Roche lobe starts from that star's motion.
    const hosts = stars.filter((s) => [...holes, ...stars].every((o) => o === s ||
      gap(s) < rocheLobe(s.mass / o.mass) * Math.hypot(o.posX - s.posX, o.posY - s.posY, o.posZ - s.posZ)));
    const host = hosts.length ? hosts.reduce(pull) : undefined;
    const owner = host ?? centres.reduce(pull);
    const local = host !== undefined || centres.length === 1 || (holes.length > 0 && holes.every((h) => h === owner || gap(owner) <
      0.5 * Math.hypot(h.posX - owner.posX, h.posY - owner.posY, h.posZ - owner.posZ)));
    if (holeMass > 0) {
      // Inside one member's Hill sphere the new hole orbits that member.
      const orbit = this.encounterOrbit(local ? [owner] : holes, x, y, z, Math.hypot(dx, dy, dz), holeMass);
      if (orbit) return orbit;
    }
    let mass = owner.mass;
    let c = [owner.posX, owner.posY, owner.posZ, owner.velX, owner.velY, owner.velZ];
    if (!local) {
      mass = centres.reduce((sum, h) => sum + h.mass, 0);
      c = [0, 1, 2, 3, 4, 5].map((k) => centres.reduce((sum, h) =>
        sum + h.mass / mass * [h.posX, h.posY, h.posZ, h.velX, h.velY, h.velZ][k], 0));
    }
    const r = Math.max(Math.hypot(c[0] - x, c[1] - y, c[2] - z), host?.radius ?? 1e-3);
    const drag = Math.hypot(dx, dy, dz);
    // A star or planet moves by the hole's Paczynski-Wiita pull; a hole orbits a hole by Newton's.
    // The body pulls its centre too: the relative orbit needs G (M + m), with the centre's own
    // horizon. A new hole's mass is handled by the encounter orbit.
    const circular = circularOrbitalSpeed(mass, r, this.config.G, this.config.c,
      holeMass <= 0 && this.config.usePaczynskiWiita && !host && holes.length > 0, !host && holes.length > 0) *
      Math.sqrt(1 + (holeMass > 0 ? 0 : bodyMass) / mass);
    if (drag <= TAP_DRAG * r) {
      // A body left at rest has no angular momentum and falls straight in.
      const main = local ? owner : centres.reduce((a, h) => (h.mass > a.mass ? h : a));
      const t = progradeTangent(main, x - c[0], y - c[1], z - c[2]);
      if (t) return [c[3] + t[0] * circular, c[4] + t[1] * circular, c[5] + t[2] * circular];
    }
    const k = drag > 0 ? circular * Math.min(1.8, (2 * drag) / r) / drag : 0;
    return [c[3] + dx * k, c[4] + dy * k, c[5] + dz * k];
  }

  /**
   * A hole placed without a real drag arrives at the far point of a bound,
   * prograde ellipse. It swings past the others at a safe distance, the pass
   * that draws out tidal tails. Null when the user's drag decides instead.
   */
  private encounterOrbit(holes: MassiveBody[], x: number, y: number, z: number,
    drag: number, holeMass: number): [number, number, number] | null {
    let mass = 0, cx = 0, cy = 0, cz = 0, vx = 0, vy = 0, vz = 0;
    for (const h of holes) {
      mass += h.mass;
      cx += h.mass * h.posX; cy += h.mass * h.posY; cz += h.mass * h.posZ;
      vx += h.mass * h.velX; vy += h.mass * h.velY; vz += h.mass * h.velZ;
    }
    const rx = x - cx / mass, ry = y - cy / mass, rz = z - cz / mass;
    const r = Math.hypot(rx, ry, rz);
    if (r < 1e-3 || drag > TAP_DRAG * r) return null;
    const main = holes.reduce((a, h) => (h.mass > a.mass ? h : a));
    const t = progradeTangent(main, rx, ry, rz);
    if (!t) return null;
    const near = Math.min(r, Math.max(11, 0.25 * r));
    const speed = Math.sqrt(2 * near / (r + near)) *
      circularOrbitalSpeed(mass + holeMass, r, this.config.G, this.config.c, false, true);
    return [vx / mass + speed * t[0], vy / mass + speed * t[1], vz / mass + speed * t[2]];
  }

  /** Move to the frame where the holes' common centre rests. Physics is unchanged. */
  recentre(): void {
    this.flushBulkDrift();
    // Sleeping gas is placed against the holes' old motion: give it back before that changes.
    this.wakeGas();
    let holes = 0, mass = 0, vx = 0, vy = 0, vz = 0;
    for (const b of this.bodies) {
      if (!b.active || b.kind !== 'black_hole') continue;
      holes++; mass += b.mass; vx += b.mass * b.velX; vy += b.mass * b.velY; vz += b.mass * b.velZ;
    }
    // A lone hole keeps its motion: there is no pair to keep in frame.
    if (holes < 2) return;
    vx /= mass; vy /= mass; vz /= mass;
    for (const b of this.bodies) {
      if (!b.active) continue;
      b.velX -= vx; b.velY -= vy; b.velZ -= vz;
    }
    const p = this.particles;
    for (let i = 0; i < p.count; i++) {
      p.velX[i] -= vx; p.velY[i] -= vy; p.velZ[i] -= vz;
    }
    this.initializeState();
  }

  /**
   * Integrates a candidate new body forward in time alongside existing massive bodies
   * to generate a live 3D trajectory preview without mutating engine state.
   */
  predictTrajectory(
    candidate: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number; mass: number; kind?: BodyKind },
    steps: number = 220,
    dt: number = 0.04
  ): Float32Array {
    const n = this.bodies.length + 1;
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
    const G = this.config.G;
    const hole = Array.from({ length: n }, (_, i) => (this.bodies[i]?.kind ?? candidate.kind) === 'black_hole');
    const rs = Array.from({ length: n }, (_, i) =>
      this.bodies[i]?.radius ?? schwarzschildRadius(candidate.mass, G, this.config.c));

    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      px[i] = b.posX;
      py[i] = b.posY;
      pz[i] = b.posZ;
      vx[i] = b.velX;
      vy[i] = b.velY;
      vz[i] = b.velZ;
      m[i] = b.active ? b.mass : 0;
    }

    const ci = this.bodies.length;
    px[ci] = candidate.posX;
    py[ci] = candidate.posY;
    pz[ci] = candidate.posZ;
    vx[ci] = candidate.velX;
    vy[ci] = candidate.velY;
    vz[ci] = candidate.velZ;
    m[ci] = candidate.mass;

    const eps2 = this.config.softening * this.config.softening;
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
          const r2 = dx * dx + dy * dy + dz * dz + eps2;
          const invR = 1 / Math.sqrt(r2);
          const gInvR3 = hole[i] !== hole[j] && this.config.usePaczynskiWiita
            ? holePull(G, rs[hole[i] ? i : j], Math.sqrt(dx * dx + dy * dy + dz * dz))
            : G * invR * invR * invR;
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
    if (candidate.kind === 'black_hole' && this.bodies.some((b) => b.active && b.kind === 'black_hole')) {
      let total = 0;
      for (let i = 0; i < n; i++) {
        if (m[i] <= 0 || (i < ci && this.bodies[i].kind !== 'black_hole')) continue;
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

  private computeEnergyRaw(): { kineticEnergy: number; potentialEnergy: number; totalEnergy: number } {
    const bodies = this.bodies;
    const n = bodies.length;
    const G = this.config.G;
    const eps2 = this.config.softening * this.config.softening;

    let kineticEnergy = 0;
    let potentialEnergy = 0;

    for (let i = 0; i < n; i++) {
      const bi = bodies[i];
      if (!bi.active) continue;
      const v2 = bi.velX * bi.velX + bi.velY * bi.velY + bi.velZ * bi.velZ;
      kineticEnergy += 0.5 * bi.mass * v2;

      for (let j = i + 1; j < n; j++) {
        const bj = bodies[j];
        if (!bj.active) continue;
        const dx = bj.posX - bi.posX;
        const dy = bj.posY - bi.posY;
        const dz = bj.posZ - bi.posZ;
        const r = Math.sqrt(dx * dx + dy * dy + dz * dz + eps2);
        const hi = bi.kind === 'black_hole', hj = bj.kind === 'black_hole';
        potentialEnergy += bi.mass * bj.mass * (hi !== hj && this.config.usePaczynskiWiita
          ? holePotential(G, hi ? bi.radius : bj.radius, Math.hypot(dx, dy, dz))
          : -G / r);
      }
    }

    return {
      kineticEnergy,
      potentialEnergy,
      totalEnergy: kineticEnergy + potentialEnergy,
    };
  }

  computeMetrics(): SystemMetrics {
    const { kineticEnergy, potentialEnergy, totalEnergy } = this.computeEnergyRaw();

    let mx = 0;
    let my = 0;
    let mz = 0;

    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      if (!b.active) continue;
      mx += b.mass * b.velX;
      my += b.mass * b.velY;
      mz += b.mass * b.velZ;
    }

    const p = this.particles;
    for (let i = 0; i < p.count; i++) {
      if (!p.flags[i]) continue;
      const pm = p.mass[i];
      mx += pm * p.velX[i];
      my += pm * p.velY[i];
      mz += pm * p.velZ[i];
    }

    const denom = Math.max(Math.abs(this.initialEnergy), 1e-12);
    const relativeEnergyDrift = this.energyInitialized
      ? Math.abs(totalEnergy - this.initialEnergy) / denom
      : 0;

    return {
      totalEnergy,
      kineticEnergy,
      potentialEnergy,
      initialEnergy: this.initialEnergy,
      relativeEnergyDrift,
      momentumX: mx,
      momentumY: my,
      momentumZ: mz,
      momentumMag: Math.hypot(mx, my, mz),
      absorbedTotal: this.absorbedTotal,
      activeParticles: p.aliveCount,
      simTime: this.simTime,
      stepCount: this.stepCount,
    };
  }

  getBarycenter(): [number, number, number] {
    let totalM = 0;
    let x = 0;
    let y = 0;
    let z = 0;
    this.system.fresh = false;
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      // A body flying off for ever must not drag the view off the scene.
      // Only the lighter side leaves: the hole it flies from keeps the view.
      if (!b.active || (2 * b.mass < this.systemNow().mass &&
          this.unbound(b.posX, b.posY, b.posZ, b.velX, b.velY, b.velZ, b))) continue;
      totalM += b.mass;
      x += b.posX * b.mass;
      y += b.posY * b.mass;
      z += b.posZ * b.mass;
    }
    const p = this.particles;
    for (let i = 0; i < p.count; i++) {
      if (!(p.flags[i] & PARTICLE_FLAG_ALIVE)) continue;
      const m = p.mass[i];
      x += p.posX[i] * m;
      y += p.posY[i] * m;
      z += p.posZ[i] * m;
      totalM += m;
    }
    if (totalM <= 0) return [0, 0, 0];
    return [x / totalM, y / totalM, z / totalM];
  }
}
