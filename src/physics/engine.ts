import {
  DEFAULT_PHYSICS_CONFIG,
  MAX_MASSIVE_BODIES,
  MAX_PARTICLES,
  circularOrbitalSpeed,
  schwarzschildRadius,
} from './types.ts';
import type {
  ImpulseParams,
  MassiveBody,
  PhysicsConfig,
  SystemMetrics,
} from './types.ts';
import {
  PARTICLE_FLAG_ALIVE,
  PARTICLE_FLAG_TIDAL,
  ParticlePool,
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
 * - Test particles (up to 50,000, flat SoA): KDK Leapfrog with toggleable Paczynski-Wiita
 *   pseudo-Newtonian potential near black holes (reproducing r_ISCO = 3 R_s and capture at 1.05 R_s).
 */
export class PhysicsEngine {
  readonly config: PhysicsConfig;
  readonly bodies: MassiveBody[] = [];
  readonly particles: ParticlePool;

  simTime = 0;
  stepCount = 0;
  absorbedTotal = 0;
  targetParticleCount = 25_000;

  private accumulator = 0;
  private initialEnergy = 0;
  private energyInitialized = false;
  private nextBodyId = 1;
  private rng = createSeededRng(42);

  // Pre-allocated flat scratch buffers for zero-allocation particle loop (BHs packed first)
  private readonly bPosX = new Float64Array(MAX_MASSIVE_BODIES);
  private readonly bPosY = new Float64Array(MAX_MASSIVE_BODIES);
  private readonly bPosZ = new Float64Array(MAX_MASSIVE_BODIES);
  private readonly bMass = new Float64Array(MAX_MASSIVE_BODIES);
  private readonly bGM = new Float64Array(MAX_MASSIVE_BODIES);
  private readonly bRs = new Float64Array(MAX_MASSIVE_BODIES);
  private readonly bMinEff = new Float64Array(MAX_MASSIVE_BODIES);
  private readonly bAbsorbSq = new Float64Array(MAX_MASSIVE_BODIES);
  private readonly bIndexMap = new Int32Array(MAX_MASSIVE_BODIES);
  private cachedBhCount = 0;

  constructor(config?: Partial<PhysicsConfig>, particleCapacity: number = MAX_PARTICLES) {
    this.config = { ...DEFAULT_PHYSICS_CONFIG, ...config };
    this.particles = new ParticlePool(particleCapacity);
  }

  reset(seed = 42): void {
    this.bodies.length = 0;
    this.particles.clear();
    this.simTime = 0;
    this.stepCount = 0;
    this.absorbedTotal = 0;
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
    if (this.bodies.length >= MAX_MASSIVE_BODIES) return null;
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
    this.bodies.push(body);
    return body;
  }

  /**
   * Must be called after scene initialization so initial accelerations and E0 are exact.
   */
  initializeState(): void {
    this.syncBlackHoleRadii();
    this.computeMassiveAccelerations();
    this.computeInitialParticleAccelerations();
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
    const maxSubsteps = 16;

    while (this.accumulator >= dt && steps < maxSubsteps) {
      this.step(dt);
      this.accumulator -= dt;
      steps++;
    }
    if (this.accumulator > dt * maxSubsteps) {
      this.accumulator = dt * maxSubsteps;
    }
    return steps;
  }

  /**
   * Single symplectic KDK Leapfrog (Velocity Verlet) step.
   */
  step(dt: number): void {
    if (!this.energyInitialized && this.bodies.length > 0) {
      this.initializeState();
    }

    const halfDt = 0.5 * dt;
    const bodies = this.bodies;
    const nBodies = bodies.length;

    // 1. Massive bodies: K1 (half-kick) + D (drift)
    for (let i = 0; i < nBodies; i++) {
      const b = bodies[i];
      if (!b.active) continue;
      b.velX += b.accX * halfDt;
      b.velY += b.accY * halfDt;
      b.velZ += b.accZ * halfDt;

      b.posX += b.velX * dt;
      b.posY += b.velY * dt;
      b.posZ += b.velZ * dt;

      if (b.flareEnergy > 0) {
        b.flareEnergy = Math.max(0, b.flareEnergy - dt * 0.65);
      }
    }

    // 2. Massive bodies: recompute pairwise Newtonian accelerations
    this.computeMassiveAccelerations();

    // 3. Massive bodies: K2 (second half-kick)
    for (let i = 0; i < nBodies; i++) {
      const b = bodies[i];
      if (!b.active) continue;
      b.velX += b.accX * halfDt;
      b.velY += b.accY * halfDt;
      b.velZ += b.accZ * halfDt;
    }

    // 4. Test particles: KDK Leapfrog + Paczynski-Wiita + absorption
    this.stepParticles(dt, halfDt);

    // 5. Tidal disruption of stars passing within Roche limit of a black hole
    if (this.config.enableTidalDisruption && nBodies >= 2) {
      this.processTidalDisruption(dt);
    }

    this.simTime += dt;
    this.stepCount++;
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
        const gInvR3 = G * invR3;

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

  private cacheActiveBodies(): number {
    const bodies = this.bodies;
    const n = bodies.length;
    const G = this.config.G;
    const absorbMul = this.config.absorptionRadiusMul;
    let activeCount = 0;

    // Pack black holes first [0..bhCount) for branchless inner loop
    for (let i = 0; i < n; i++) {
      const b = bodies[i];
      if (!b.active || b.kind !== 'black_hole') continue;
      this.bPosX[activeCount] = b.posX;
      this.bPosY[activeCount] = b.posY;
      this.bPosZ[activeCount] = b.posZ;
      this.bMass[activeCount] = b.mass;
      this.bGM[activeCount] = G * b.mass;
      this.bRs[activeCount] = b.radius;
      this.bMinEff[activeCount] = 0.04 * b.radius;
      const absR = b.radius * absorbMul;
      this.bAbsorbSq[activeCount] = absR * absR;
      this.bIndexMap[activeCount] = i;
      activeCount++;
    }
    this.cachedBhCount = activeCount;

    // Pack stars & planets [bhCount..activeCount)
    for (let i = 0; i < n; i++) {
      const b = bodies[i];
      if (!b.active || b.kind === 'black_hole') continue;
      this.bPosX[activeCount] = b.posX;
      this.bPosY[activeCount] = b.posY;
      this.bPosZ[activeCount] = b.posZ;
      this.bMass[activeCount] = b.mass;
      this.bGM[activeCount] = G * b.mass;
      this.bRs[activeCount] = b.radius;
      this.bMinEff[activeCount] = 0;
      this.bAbsorbSq[activeCount] = 0;
      this.bIndexMap[activeCount] = i;
      activeCount++;
    }
    return activeCount;
  }

  private computeInitialParticleAccelerations(): void {
    const activeBodies = this.cacheActiveBodies();
    if (activeBodies === 0) return;
    const bhCount = this.cachedBhCount;

    const p = this.particles;
    const count = p.count;
    const eps2 = this.config.softening * this.config.softening;
    const usePW = this.config.usePaczynskiWiita;

    const posX = p.posX;
    const posY = p.posY;
    const posZ = p.posZ;
    const accX = p.accX;
    const accY = p.accY;
    const accZ = p.accZ;
    const flags = p.flags;

    const bx = this.bPosX;
    const by = this.bPosY;
    const bz = this.bPosZ;
    const bGM = this.bGM;
    const brs = this.bRs;
    const bMinEff = this.bMinEff;
    const bAbsSq = this.bAbsorbSq;

    for (let i = 0; i < count; i++) {
      if ((flags[i] & PARTICLE_FLAG_ALIVE) === 0) continue;
      const px = posX[i];
      const py = posY[i];
      const pz = posZ[i];
      let ax = 0;
      let ay = 0;
      let az = 0;
      let insideHorizon = false;

      for (let j = 0; j < bhCount; j++) {
        const dx = bx[j] - px;
        const dy = by[j] - py;
        const dz = bz[j] - pz;
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 <= bAbsSq[j]) {
          insideHorizon = true;
          break;
        }
        if (usePW) {
          const r = Math.sqrt(r2);
          const dr = r - brs[j];
          const eff = dr > bMinEff[j] ? dr : bMinEff[j];
          const factor = bGM[j] / (eff * eff * r);
          ax += dx * factor;
          ay += dy * factor;
          az += dz * factor;
        } else {
          const invR = 1 / Math.sqrt(r2 + eps2);
          const factor = bGM[j] * invR * invR * invR;
          ax += dx * factor;
          ay += dy * factor;
          az += dz * factor;
        }
      }

      if (insideHorizon) {
        accX[i] = 0;
        accY[i] = 0;
        accZ[i] = 0;
        continue;
      }

      for (let j = bhCount; j < activeBodies; j++) {
        const dx = bx[j] - px;
        const dy = by[j] - py;
        const dz = bz[j] - pz;
        const invR = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz + eps2);
        const factor = bGM[j] * invR * invR * invR;
        ax += dx * factor;
        ay += dy * factor;
        az += dz * factor;
      }

      accX[i] = ax;
      accY[i] = ay;
      accZ[i] = az;
    }
  }

  private stepParticles(dt: number, halfDt: number): void {
    const p = this.particles;
    const count = p.count;
    if (count === 0) return;

    const activeBodies = this.cacheActiveBodies();
    if (activeBodies === 0) return;

    const G = this.config.G;
    const eps2 = this.config.softening * this.config.softening;
    const usePW = this.config.usePaczynskiWiita;
    const feedEnabled = this.config.enableAccretionFeed;
    const invC2 = 1 / (this.config.c * this.config.c);

    const posX = p.posX;
    const posY = p.posY;
    const posZ = p.posZ;
    const velX = p.velX;
    const velY = p.velY;
    const velZ = p.velZ;
    const accX = p.accX;
    const accY = p.accY;
    const accZ = p.accZ;
    const temp = p.temp;
    const mass = p.mass;
    const age = p.age;
    const flags = p.flags;

    const bhCount = this.cachedBhCount;
    const bx = this.bPosX;
    const by = this.bPosY;
    const bz = this.bPosZ;
    const bm = this.bMass;
    const bGM = this.bGM;
    const brs = this.bRs;
    const bMinEff = this.bMinEff;
    const bAbsSq = this.bAbsorbSq;
    const bMap = this.bIndexMap;
    const updateTempThisStep = (this.stepCount & 3) === 0;
    const tempBlend = dt * 6.0 < 1 ? dt * 6.0 : 1;

    for (let i = 0; i < count; i++) {
      if ((flags[i] & PARTICLE_FLAG_ALIVE) === 0) continue;

      // K1 + D
      let vx = velX[i] + accX[i] * halfDt;
      let vy = velY[i] + accY[i] * halfDt;
      let vz = velZ[i] + accZ[i] * halfDt;

      const px = posX[i] + vx * dt;
      const py = posY[i] + vy * dt;
      const pz = posZ[i] + vz * dt;

      let ax = 0;
      let ay = 0;
      let az = 0;
      let absorbedBy = -1;
      let nearestBHFactor = 0;

      // Tight loop 1: Black holes (horizon capture + Paczynski-Wiita / Newtonian)
      if (usePW) {
        for (let j = 0; j < bhCount; j++) {
          const dx = bx[j] - px;
          const dy = by[j] - py;
          const dz = bz[j] - pz;
          const r2 = dx * dx + dy * dy + dz * dz;
          if (r2 <= bAbsSq[j]) {
            absorbedBy = j;
            break;
          }
          const r = Math.sqrt(r2);
          const rs = brs[j];
          if (updateTempThisStep) {
            const prox = rs / r;
            if (prox > nearestBHFactor) nearestBHFactor = prox;
          }
          const dr = r - rs;
          const eff = dr > bMinEff[j] ? dr : bMinEff[j];
          const factor = bGM[j] / (eff * eff * r);
          ax += dx * factor;
          ay += dy * factor;
          az += dz * factor;
        }
      } else {
        for (let j = 0; j < bhCount; j++) {
          const dx = bx[j] - px;
          const dy = by[j] - py;
          const dz = bz[j] - pz;
          const r2 = dx * dx + dy * dy + dz * dz;
          if (r2 <= bAbsSq[j]) {
            absorbedBy = j;
            break;
          }
          const invR = 1 / Math.sqrt(r2 + eps2);
          if (updateTempThisStep) {
            const prox = brs[j] * invR;
            if (prox > nearestBHFactor) nearestBHFactor = prox;
          }
          const factor = bGM[j] * invR * invR * invR;
          ax += dx * factor;
          ay += dy * factor;
          az += dz * factor;
        }
      }

      if (absorbedBy >= 0) {
        const body = this.bodies[bMap[absorbedBy]];
        const pm = mass[i];
        // Conserve total linear momentum of (BH + particle)
        const newMass = body.mass + pm;
        const invNewMass = 1 / newMass;
        body.velX = (body.velX * body.mass + vx * pm) * invNewMass;
        body.velY = (body.velY * body.mass + vy * pm) * invNewMass;
        body.velZ = (body.velZ * body.mass + vz * pm) * invNewMass;
        body.mass = newMass;
        body.radius = 2 * G * newMass * invC2;
        body.flareEnergy = Math.min(3.0, body.flareEnergy + 0.008);
        body.absorbedCount++;

        // Keep cached values coherent for remaining particles in this tick
        bm[absorbedBy] = newMass;
        bGM[absorbedBy] = G * newMass;
        brs[absorbedBy] = body.radius;
        bMinEff[absorbedBy] = 0.04 * body.radius;
        const absR = body.radius * this.config.absorptionRadiusMul;
        bAbsSq[absorbedBy] = absR * absR;

        this.absorbedTotal++;

        if (feedEnabled) {
          this.respawnInAccretionStream(i, body);
        } else {
          p.kill(i);
        }
        continue;
      }

      // Tight loop 2: Stars & planets (Newtonian)
      for (let j = bhCount; j < activeBodies; j++) {
        const dx = bx[j] - px;
        const dy = by[j] - py;
        const dz = bz[j] - pz;
        const invR = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz + eps2);
        const factor = bGM[j] * invR * invR * invR;
        ax += dx * factor;
        ay += dy * factor;
        az += dz * factor;
      }

      // K2
      vx += ax * halfDt;
      vy += ay * halfDt;
      vz += az * halfDt;

      posX[i] = px;
      posY[i] = py;
      posZ[i] = pz;
      velX[i] = vx;
      velY[i] = vy;
      velZ[i] = vz;
      accX[i] = ax;
      accY[i] = ay;
      accZ[i] = az;
      age[i] += dt;

      if (updateTempThisStep) {
        const speedSq = vx * vx + vy * vy + vz * vz;
        const rawTemp = 2800 + nearestBHFactor * 18000 + speedSq * 450;
        const targetTemp = rawTemp < 22000 ? rawTemp : 22000;
        temp[i] += (targetTemp - temp[i]) * tempBlend;
      }
    }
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
    p.posX[index] = bh.posX + rx;
    p.posY[index] = bh.posY + ry;
    p.posZ[index] = bh.posZ + rz;
    p.velX[index] = bh.velX + tx * speed * (0.97 + this.rng() * 0.06);
    p.velY[index] = bh.velY + ty * speed * (0.97 + this.rng() * 0.06);
    p.velZ[index] = bh.velZ + tz * speed * (0.97 + this.rng() * 0.06);
    p.accX[index] = 0;
    p.accY[index] = 0;
    p.accZ[index] = 0;
    p.temp[index] = 3600 + this.rng() * 1400;
    p.age[index] = 0;
    p.flags[index] = PARTICLE_FLAG_ALIVE;
  }

  /**
   * Tidal stripping: when a star passes inside r_Roche = 2.44 * R_star * (M_BH / M_star)^(1/3),
   * it sheds luminous test particles along the BH-star tidal axis.
   */
  private processTidalDisruption(dt: number): void {
    const bodies = this.bodies;
    const n = bodies.length;
    for (let i = 0; i < n; i++) {
      const star = bodies[i];
      if (!star.active || star.kind !== 'star' || star.mass <= 0.05) continue;

      for (let j = 0; j < n; j++) {
        const bh = bodies[j];
        if (!bh.active || bh.kind !== 'black_hole') continue;

        const dx = bh.posX - star.posX;
        const dy = bh.posY - star.posY;
        const dz = bh.posZ - star.posZ;
        const r = Math.hypot(dx, dy, dz);

        const roche = 2.44 * star.radius * Math.cbrt(bh.mass / Math.max(star.mass, 0.01));
        if (r < roche && r > bh.radius * 1.2) {
          const severity = Math.min(1, (roche - r) / roche);
          const emitCount = Math.min(14, Math.max(1, Math.floor(severity * 10 * (dt * 60))));
          const nx = dx / r;
          const ny = dy / r;
          const nz = dz / r;

          const particleMass = 1e-4;
          for (let k = 0; k < emitCount; k++) {
            const slot = this.particles.acquireSlot(this.targetParticleCount);
            const sign = k % 2 === 0 ? 1 : -1;
            const spread = star.radius * (0.8 + this.rng() * 0.6);
            const jx = (this.rng() - 0.5) * star.radius * 0.5;
            const jy = (this.rng() - 0.5) * star.radius * 0.5;
            const jz = (this.rng() - 0.5) * star.radius * 0.5;

            const px = star.posX + nx * sign * spread + jx;
            const py = star.posY + ny * sign * spread + jy;
            const pz = star.posZ + nz * sign * spread + jz;

            const kick = 0.25 * severity;
            const vx = star.velX + nx * sign * kick + (this.rng() - 0.5) * 0.15;
            const vy = star.velY + ny * sign * kick + (this.rng() - 0.5) * 0.15;
            const vz = star.velZ + nz * sign * kick + (this.rng() - 0.5) * 0.15;

            this.particles.setParticle(
              slot,
              px,
              py,
              pz,
              vx,
              vy,
              vz,
              Math.min(18000, star.colorTemp * 1.35),
              particleMass,
              PARTICLE_FLAG_ALIVE | PARTICLE_FLAG_TIDAL
            );
            star.mass = Math.max(0.05, star.mass - particleMass);
          }
        }
      }
    }
  }

  /**
   * Apply a localized kinetic/gravitational impulse to particles within a radius.
   */
  applyImpulse(params: ImpulseParams): number {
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
   * Integrates a candidate new body forward in time alongside existing massive bodies
   * to generate a live 3D trajectory preview without mutating engine state.
   */
  predictTrajectory(
    candidate: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number; mass: number },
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

    const G = this.config.G;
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
          const gInvR3 = G * invR * invR * invR;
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
      out[s * 3] = px[ci];
      out[s * 3 + 1] = py[ci];
      out[s * 3 + 2] = pz[ci];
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
        potentialEnergy -= (G * bi.mass * bj.mass) / r;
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
      if ((p.flags[i] & PARTICLE_FLAG_ALIVE) === 0) continue;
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
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      if (!b.active) continue;
      totalM += b.mass;
      x += b.posX * b.mass;
      y += b.posY * b.mass;
      z += b.posZ * b.mass;
    }
    if (totalM <= 0) return [0, 0, 0];
    return [x / totalM, y / totalM, z / totalM];
  }
}
