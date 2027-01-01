import { describe, expect, it } from 'vitest';
import { GasCollisions } from './collisions.ts';
import { ParticlePool } from './particlePool.ts';
import { createSeededRng, PhysicsEngine } from './engine.ts';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL } from './particlePool.ts';
import { addDiskAround, loadScenePreset, spawnInfallingStar } from '../scenes/presets.ts';
import { circularOrbitalSpeed, SCENE_RADIUS, schwarzschildRadius } from './types.ts';

describe('EinHole Physics Core — Gate 1 Numerical Verification', () => {
  it('1. Binary orbit (2 massive bodies, 10,000 steps): |dE/E0| < 1e-4, |dP| < 1e-10, stable orbit', () => {
    const engine = new PhysicsEngine({
      G: 1.0,
      c: 5.0,
      softening: 0.05,
      fixedDt: 0.005,
      enableTidalDisruption: false,
    });

    const m1 = 18.0;
    const m2 = 12.0;
    const M = m1 + m2;
    const d0 = 18.0;
    const eps = engine.config.softening;
    const vRel = Math.sqrt((engine.config.G * M * d0 * d0) / Math.pow(d0 * d0 + eps * eps, 1.5));

    engine.addBody({
      name: 'BH-1',
      kind: 'black_hole',
      mass: m1,
      radius: 1.44,
      posX: -(m2 / M) * d0,
      posY: 0,
      posZ: 0,
      velX: 0,
      velY: 0,
      velZ: -(m2 / M) * vRel,
      colorTemp: 7000,
      diskNormalX: 0,
      diskNormalY: 1,
      diskNormalZ: 0,
      diskInnerMul: 2.6,
      diskOuterMul: 6.0,
      spin: 0.8,
    });

    engine.addBody({
      name: 'BH-2',
      kind: 'black_hole',
      mass: m2,
      radius: 0.96,
      posX: (m1 / M) * d0,
      posY: 0,
      posZ: 0,
      velX: 0,
      velY: 0,
      velZ: (m1 / M) * vRel,
      colorTemp: 6200,
      diskNormalX: 0,
      diskNormalY: 1,
      diskNormalZ: 0,
      diskInnerMul: 2.6,
      diskOuterMul: 6.0,
      spin: 0.8,
    });

    engine.initializeState();
    const initial = engine.computeMetrics();
    const p0x = initial.momentumX;
    const p0y = initial.momentumY;
    const p0z = initial.momentumZ;

    let minSep = Infinity;
    let maxSep = 0;

    for (let s = 0; s < 10_000; s++) {
      engine.step(0.005);
      if (s % 100 === 0) {
        const b1 = engine.bodies[0];
        const b2 = engine.bodies[1];
        const sep = Math.hypot(b2.posX - b1.posX, b2.posY - b1.posY, b2.posZ - b1.posZ);
        if (sep < minSep) minSep = sep;
        if (sep > maxSep) maxSep = sep;
      }
    }

    const final = engine.computeMetrics();
    const dP = Math.hypot(
      final.momentumX - p0x,
      final.momentumY - p0y,
      final.momentumZ - p0z
    );

    console.log(
      `[Gate 1.1] Binary 10k steps: |dE/E0|=${final.relativeEnergyDrift.toExponential(3)}, |dP|=${dP.toExponential(3)}, sep=[${minSep.toFixed(3)}, ${maxSep.toFixed(3)}]`
    );

    expect(final.relativeEnergyDrift).toBeLessThan(1e-4);
    expect(dP).toBeLessThan(1e-10);
    // Orbit neither collapses nor escapes
    expect(minSep).toBeGreaterThan(d0 * 0.95);
    expect(maxSep).toBeLessThan(d0 * 1.05);
  });

  it('2. Absorption test: particle crossing r <= 1.05 R_s is absorbed with momentum conservation', () => {
    const engine = new PhysicsEngine({
      G: 1.0,
      c: 5.0,
      usePaczynskiWiita: true,
      absorptionRadiusMul: 1.05,
      enableAccretionFeed: false,
      enableTidalDisruption: false,
    });

    const mBH = 25.0;
    const rs = schwarzschildRadius(mBH, 1.0, 5.0); // 2.0

    engine.addBody({
      name: 'Central BH',
      kind: 'black_hole',
      mass: mBH,
      radius: rs,
      posX: 0,
      posY: 0,
      posZ: 0,
      velX: 0.1,
      velY: -0.05,
      velZ: 0.02,
      colorTemp: 7000,
      diskNormalX: 0,
      diskNormalY: 1,
      diskNormalZ: 0,
      diskInnerMul: 2.6,
      diskOuterMul: 12.0,
      spin: 0.8,
    });

    const pMass = 0.05;
    // Place particle right outside 1.05 R_s moving inward so it crosses within a few steps
    engine.particles.setParticle(
      0,
      rs * 1.08,
      0,
      0,
      -4.0,
      1.5,
      -0.8,
      9000,
      pMass,
      PARTICLE_FLAG_ALIVE
    );

    engine.initializeState();
    // Exact momentum before capture (BH + particle)
    const bh = engine.bodies[0];
    const p0x = bh.mass * bh.velX + pMass * engine.particles.velX[0];
    const p0y = bh.mass * bh.velY + pMass * engine.particles.velY[0];
    const p0z = bh.mass * bh.velZ + pMass * engine.particles.velZ[0];

    for (let s = 0; s < 30; s++) {
      engine.step(0.005);
      if (engine.absorbedTotal > 0) break;
    }

    expect(engine.absorbedTotal).toBe(1);
    expect(engine.particles.aliveCount).toBe(0);
    expect(bh.mass).toBeCloseTo(mBH + pMass, 5);

    const p1x = bh.mass * bh.velX;
    const p1y = bh.mass * bh.velY;
    const p1z = bh.mass * bh.velZ;
    // Body recoil must balance infall, even before the inelastic capture.
    expect(Math.hypot(p1x - p0x, p1y - p0y, p1z - p0z)).toBeLessThan(1e-6);
    const engineDirect = new PhysicsEngine({
      G: 1.0,
      c: 5.0,
      usePaczynskiWiita: true,
      absorptionRadiusMul: 1.05,
      enableAccretionFeed: false,
      enableTidalDisruption: false,
    });
    engineDirect.addBody({
      name: 'Direct BH',
      kind: 'black_hole',
      mass: mBH,
      radius: rs,
      posX: 0,
      posY: 0,
      posZ: 0,
      velX: 0.2,
      velY: -0.1,
      velZ: 0.05,
      colorTemp: 7000,
      diskNormalX: 0,
      diskNormalY: 1,
      diskNormalZ: 0,
      diskInnerMul: 2.6,
      diskOuterMul: 12.0,
      spin: 0.8,
    });
    engineDirect.particles.setParticle(
      0,
      rs * 1.02,
      0,
      0,
      -2.0,
      3.0,
      -1.0,
      9000,
      pMass,
      PARTICLE_FLAG_ALIVE
    );
    // Zero initial acceleration so K1 half-kick doesn't alter pre-capture velocity before instant capture
    const bDirect = engineDirect.bodies[0];
    const pmActual = engineDirect.particles.mass[0];
    const dP0x = bDirect.mass * bDirect.velX + pmActual * engineDirect.particles.velX[0];
    const dP0y = bDirect.mass * bDirect.velY + pmActual * engineDirect.particles.velY[0];
    const dP0z = bDirect.mass * bDirect.velZ + pmActual * engineDirect.particles.velZ[0];

    engineDirect.step(0.005);

    const dP1x = bDirect.mass * bDirect.velX;
    const dP1y = bDirect.mass * bDirect.velY;
    const dP1z = bDirect.mass * bDirect.velZ;
    const captureMomentumErr = Math.hypot(dP1x - dP0x, dP1y - dP0y, dP1z - dP0z);

    console.log(
      `[Gate 1.2] Absorption test: absorbed=${engineDirect.absorbedTotal}, capture |dP|=${captureMomentumErr.toExponential(3)}, infall |dP|=${Math.hypot(p1x - p0x, p1y - p0y, p1z - p0z).toExponential(3)}`
    );

    expect(engineDirect.absorbedTotal).toBe(1);
    expect(captureMomentumErr).toBeLessThan(1e-6);
  });

  it('3. CPU performance test: 1 step for 30,000 particles + 4 massive bodies < 4 ms', () => {
    const engine = new PhysicsEngine({
      G: 1.0,
      c: 5.0,
      usePaczynskiWiita: true,
      enableTidalDisruption: false,
    });

    // At 30k parcels each 30-step cycle includes five body force updates
    // and one gas solve. Start every sample from the same seeded scene.
    const runs = 30;
    const batch = () => {
      loadScenePreset(engine, 'binary', 30_000);
      // Add 2 extra massive bodies to have exactly 4 massive bodies
      engine.addBody({
        name: 'Companion Star 1',
        kind: 'star',
        mass: 0.5,
        radius: 0.6,
        posX: 0,
        posY: 12,
        posZ: 28,
        velX: -1.0,
        velY: 0,
        velZ: 0,
        colorTemp: 6500,
        diskNormalX: 0,
        diskNormalY: 1,
        diskNormalZ: 0,
        diskInnerMul: 0,
        diskOuterMul: 0,
        spin: 0,
      });
      engine.addBody({
        name: 'Companion Planet 2',
        kind: 'planet',
        mass: 0.1,
        radius: 0.35,
        posX: 0,
        posY: 12,
        posZ: -32,
        velX: 0.95,
        velY: 0,
        velZ: 0,
        colorTemp: 4000,
        diskNormalX: 0,
        diskNormalY: 1,
        diskNormalZ: 0,
        diskInnerMul: 0,
        diskOuterMul: 0,
        spin: 0,
      });
      engine.initializeState();

      expect(engine.bodies.length).toBe(4);
      expect(engine.particles.count).toBe(30_000);

      const t0 = performance.now();
      for (let r = 0; r < runs; r++) engine.step(1 / 120);
      const elapsed = (performance.now() - t0) / runs;
      expect(engine.particles.aliveCount).toBe(30_000);
      return elapsed;
    };

    batch(); // Warm up the full cycle, including the gas solver.
    const batches = Array.from({ length: 5 }, batch);
    const elapsedMs = batches.sort((a, b) => a - b)[2];
    console.log(`[Gate 1.3] CPU perf (30,000 particles + 4 bodies): ${elapsedMs.toFixed(3)} ms/step`);

    expect(elapsedMs).toBeLessThan(4.0);
  });

  it('4. All presets initialize cleanly without NaN or instant collapse', () => {
    const engine = new PhysicsEngine();
    for (const id of ['gargantua', 'binary', 'tidal_collision', 'cloud'] as const) {
      loadScenePreset(engine, id, 4000);
      for (let s = 0; s < 60; s++) {
        engine.step(1 / 120);
      }
      const metrics = engine.computeMetrics();
      expect(Number.isFinite(metrics.totalEnergy)).toBe(true);
      expect(Number.isFinite(metrics.momentumMag)).toBe(true);
      expect(metrics.activeParticles).toBeGreaterThan(3500);
    }
  });
});

describe('Gargantua close passage', () => {
  function binaryWithNoDisk() {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', 2000);
    engine.particles.clear();
    engine.initializeState();
    return engine;
  }

  it('accelerates inbound, stretches along the tidal axis and launches both tips', () => {
    const engine = binaryWithNoDisk();
    const [bh, star] = engine.bodies;
    const p = engine.particles;
    const speed = () => Math.hypot(star.velX, star.velY, star.velZ);
    const acceleration = () => Math.hypot(star.accX, star.accY, star.accZ);
    const initialSpeed = speed();
    const initialAcceleration = acceleration();
    const initialTide = engine.tidalField(star)!;
    const initialMass = bh.mass + star.mass;
    expect(initialTide.distance).toBeGreaterThan(initialTide.roche);

    for (let i = 0; i < 600 && !p.count; i++) engine.step(engine.config.fixedDt);
    expect(p.count).toBe(2);
    const tide = engine.tidalField(star)!;
    expect(tide.distance).toBeLessThan(tide.roche);
    expect(p.mass[0]).toBe(p.mass[1]);
    for (const i of [0, 1]) {
      expect(p.flags[i] & PARTICLE_FLAG_TIDAL).toBeTruthy();
      const sign = i === 0 ? 1 : -1;
      const tip = sign * star.radius;
      expect(p.posX[i] - star.posX).toBeCloseTo(tip * tide.x, 5);
      expect(p.posY[i] - star.posY).toBeCloseTo(tip * tide.y, 5);
      expect(p.posZ[i] - star.posZ).toBeCloseTo(tip * tide.z, 5);
    }

    // Frozen-in: each tip leaves with the velocity of the star, not with a kick.
    for (const i of [0, 1]) {
      expect(p.velX[i]).toBeCloseTo(star.velX, 2);
      expect(p.velY[i]).toBeCloseTo(star.velY, 2);
      expect(p.velZ[i]).toBeCloseTo(star.velZ, 2);
    }
    const separation = () => Math.hypot(p.posX[0] - p.posX[1], p.posY[0] - p.posY[1], p.posZ[0] - p.posZ[1]);
    const released = separation();
    for (let i = 0; i < 12; i++) engine.step(engine.config.fixedDt);
    expect(separation()).toBeGreaterThan(released);
    expect(Math.hypot(p.accX[0], p.accY[0], p.accZ[0])).toBeGreaterThan(0);

    // Paczynski-Wiita potential per unit mass for the two bodies (G = 1).
    const gm = () => engine.config.G * (bh.mass + star.mass);
    const rel = () => ({
      r: Math.hypot(star.posX - bh.posX, star.posY - bh.posY, star.posZ - bh.posZ),
      v2: (star.velX - bh.velX) ** 2 + (star.velY - bh.velY) ** 2 + (star.velZ - bh.velZ) ** 2,
    });
    const energy = () => rel().v2 / 2 - gm() / (rel().r - bh.radius);
    const startEnergy = energy();
    // Mass shed on the way lowers the pair's mass, so each loss moves the
    // energy by G dm / (r - rs). That part is not a change of the orbit.
    let shedEnergy = 0;
    while (engine.tidalField(star)!.distance > 8) {
      const mass = star.mass;
      engine.step(engine.config.fixedDt);
      shedEnergy += engine.config.G * (mass - star.mass) / (rel().r - bh.radius);
    }
    const peak = engine.tidalField(star)!;
    expect(speed()).toBeGreaterThan(1.5 * initialSpeed);
    // The star accelerates inward exactly as far as the hole's potential allows.
    expect(Math.abs((energy() - shedEnergy) / startEnergy - 1)).toBeLessThan(0.02);
    // The star's side only: the hole also feels the debris that falls next to it.
    const pull = Math.hypot(star.accX, star.accY, star.accZ);
    expect(pull / (engine.config.G * bh.mass / (rel().r - bh.radius) ** 2)).toBeCloseTo(1, 2);
    expect(acceleration()).toBeGreaterThan(5 * initialAcceleration);
    expect(peak.gradient).toBeCloseTo(2 * engine.config.G * bh.mass / peak.distance ** 3, 9);
    // The longest shape of a whole star: Roche contact (tideShape.law.test.ts).
    expect(peak.stretch ** 1.5).toBeCloseTo(10.686 / 6.902, 6);
    while (engine.simTime < 12 && star.active) engine.step(engine.config.fixedDt);
    expect(star.active).toBe(false);
    expect(star.mass).toBe(0);
    expect(p.aliveCount).toBeGreaterThan(100);
    expect(engine.computeMetrics().momentumMag).toBeLessThan(1e-5);
    let total = bh.mass + star.mass;
    for (let i = 0; i < p.count; i++) {
      if (p.flags[i] & PARTICLE_FLAG_ALIVE) total += p.mass[i];
    }
    expect(total).toBeCloseTo(initialMass, 6);
  });

  it('keeps the regularized plunge and breakup near light speed at most in the live disk', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', 5000);
    const p = engine.particles;
    // Take almost all angular momentum away: the star dives and feeds the hole.
    const star = engine.bodies[1];
    star.velX *= 0.05;
    star.velZ *= 0.05;
    engine.initializeState();
    const before = engine.computeMetrics();
    const { G, c, fixedDt } = engine.config;
    const bh = engine.bodies[0];
    for (const r of [1.1, 2, 3, 4]) {
      const radius = r * bh.radius;
      const v = circularOrbitalSpeed(bh.mass, radius, G, c, true, true);
      expect(v * v / radius).toBeCloseTo(G * bh.mass / (radius - bh.radius) ** 2, 9);
    }
    let maxSpeed2 = 0;
    const totalMass = () => bh.mass + engine.bodies[1].mass +
      p.mass.subarray(0, p.count).reduce((sum, m, i) => sum + (p.flags[i] & PARTICLE_FLAG_ALIVE ? m : 0), 0);
    const massBefore = totalMass();
    for (let s = 0; s < 2880; s++) {
      engine.step(fixedDt);
      for (let i = 0; i < p.count; i++) {
        if (p.flags[i] & PARTICLE_FLAG_ALIVE) {
          maxSpeed2 = Math.max(maxSpeed2, p.velX[i] ** 2 + p.velY[i] ** 2 + p.velZ[i] ** 2);
        }
      }
    }
    const after = engine.computeMetrics();
    // A guard against a runaway step, not a law. The speed in this potential is a calculated one:
    // unbound gas may pass c (arXiv:0904.0913 section 3). Bodies stay below c.
    expect(Math.sqrt(maxSpeed2)).toBeLessThan(1.1 * c);
    for (const b of engine.bodies) if (b.active) expect(Math.hypot(b.velX, b.velY, b.velZ)).toBeLessThan(c);
    expect(totalMass()).toBeCloseTo(massBefore, 5);
    expect(engine.absorbedTotal).toBeGreaterThan(0);
    expect(bh.mass).toBeGreaterThan(25);
    expect(engine.bodies[1].active).toBe(false);
    expect(Math.hypot(after.momentumX - before.momentumX, after.momentumY - before.momentumY,
      after.momentumZ - before.momentumZ)).toBeLessThan(1e-5);
  });

  it('respects disabled tides and does not overwrite a full pool on stripping', () => {
    const engine = binaryWithNoDisk();
    const star = engine.bodies[1];
    const mass = star.mass;
    engine.config.enableTidalDisruption = false;
    const [bh] = engine.bodies;
    const distance = () => Math.hypot(star.posX - bh.posX, star.posY - bh.posY, star.posZ - bh.posZ);
    while (distance() > 8 && engine.simTime < 30) engine.step(engine.config.fixedDt);
    expect(engine.tidalField(star)).toBeNull();
    expect(star.mass).toBe(mass);
    expect(engine.particles.count).toBe(0);

    engine.config.enableTidalDisruption = true;
    expect(engine.tidalField(star)!.stretch ** 1.5).toBeCloseTo(10.686 / 6.902, 6);
    const p = engine.particles;
    for (let i = 0; i < p.capacity; i++) {
      p.setParticle(i, 50, 0, 0, 0, 0, 0, 3000, 1e-4);
    }
    engine.step(engine.config.fixedDt);
    expect(star.mass).toBe(mass);
    expect(p.aliveCount).toBe(p.capacity);
    expect(p.flags.every(flag => flag === PARTICLE_FLAG_ALIVE)).toBe(true);
  });
});

describe('Gas, recoil and world boundary', () => {
  it('collapses without a central mass only when gravity is applied', () => {
    const engine = new PhysicsEngine();
    function rms() {
      const p = engine.particles;
      let sum = 0;
      for (let i = 0; i < p.count; i++) sum += p.posX[i] ** 2 + p.posY[i] ** 2 + p.posZ[i] ** 2;
      return Math.sqrt(sum / p.count);
    }
    for (const gravity of [0, 1]) {
      engine.config.G = 1;
      loadScenePreset(engine, 'cloud', 2000);
      engine.config.G = gravity;
      engine.initializeState();
      expect(engine.bodies).toHaveLength(0);
      const initial = rms();
      const momentum = engine.computeMetrics().momentumMag;
      for (let i = 0; i < 480; i++) engine.step(engine.config.fixedDt);
      if (gravity) expect(rms()).toBeLessThan(0.8 * initial);
      else expect(rms()).toBeGreaterThan(initial);
      expect(engine.computeMetrics().momentumMag).toBeCloseTo(momentum, 5);
    }
  });

  it('represents the same amount of gas at different resolutions', () => {
    const engine = new PhysicsEngine();
    for (const id of ['gargantua', 'binary', 'tidal_collision', 'cloud'] as const) {
      for (const n of [2000, 5001]) {
        loadScenePreset(engine, id, n);
        const p = engine.particles;
        const total = p.mass.subarray(0, p.count).reduce((a, b) => a + b, 0);
        expect(total).toBeCloseTo(id === 'cloud' ? 6 : 2.5, 5);
      }
    }
  });

  it('exchanges momentum before capture and grows only by captured mass', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', 2000);
    const [bh, star] = engine.bodies;
    star.active = false;
    const p = engine.particles;
    p.clear();
    p.setParticle(0, bh.posX + 2.5 * bh.radius, bh.posY, bh.posZ, -1, 0, 0, 4200, 0.01);
    engine.initializeState();
    const initial = engine.computeMetrics();
    const mass = bh.mass;
    expect(bh.accX).toBeGreaterThan(0);
    expect(bh.accX * mass + p.accX[0] * p.mass[0]).toBeCloseTo(0, 6);
    for (let i = 0; i < 100 && p.aliveCount; i++) {
      expect(bh.mass).toBe(mass);
      engine.step(engine.config.fixedDt);
    }
    expect(p.aliveCount).toBe(0);
    expect(engine.suppliedMass).toBe(0);
    expect(bh.mass).toBeCloseTo(mass + 0.01, 7);
    expect(bh.radius).toBeCloseTo(schwarzschildRadius(bh.mass, 1, 5), 8);
    expect(engine.computeMetrics().momentumX).toBeCloseTo(initial.momentumX, 6);
  });

  it('captures an intact star once even with tidal stripping disabled', () => {
    const engine = new PhysicsEngine({ enableTidalDisruption: false });
    loadScenePreset(engine, 'gargantua', 2000);
    engine.particles.clear();
    const [bh, star] = engine.bodies;
    star.posX = bh.posX + 1;
    star.posY = bh.posY;
    star.posZ = bh.posZ;
    engine.initializeState();
    const initial = engine.computeMetrics();
    engine.step(engine.config.fixedDt);
    engine.step(engine.config.fixedDt);
    expect(star.active).toBe(false);
    expect(bh.mass).toBeCloseTo(25.55);
    expect(engine.absorbedTotal).toBe(1);
    expect(engine.computeMetrics().momentumX).toBeCloseTo(initial.momentumX, 9);
  });

  it('feeds and strips beyond the edge of the scene as inside it', () => {
    const engine = new PhysicsEngine({ enableAccretionFeed: true }, 20);
    const p = engine.particles;
    loadScenePreset(engine, 'gargantua', 20);
    const [bh, star] = engine.bodies;
    star.active = false;
    bh.posX = SCENE_RADIUS + 50;
    bh.posY = bh.posZ = bh.velX = bh.velY = bh.velZ = 0;
    p.clear();
    for (let i = 0; i < 10; i++) p.setParticle(i, bh.posX, 0, 0, 0, 0, 0, 3500, 0.01);
    engine.initializeState();
    engine.step(engine.config.fixedDt);
    expect(engine.absorbedTotal).toBe(10);
    expect(p.aliveCount).toBeGreaterThan(0);
    expect(engine.suppliedMass).toBeCloseTo(p.aliveCount * 0.01, 6);

    p.clear();
    star.active = true;
    star.posX = SCENE_RADIUS + 50;
    star.posY = star.posZ = star.velX = star.velY = star.velZ = 0;
    bh.posX = star.posX - 12;
    engine.initializeState();
    engine.step(engine.config.fixedDt);
    expect(p.aliveCount).toBe(2);
  });

});

describe('recurring infall', () => {
  it('sends each new star on an orbit that gravity alone tears apart', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua');
    for (let i = 0; i < 60 * 10; i++) engine.update(1 / 60);
    expect(engine.bodies.some((b) => b.active && b.kind === 'star')).toBe(false);
    expect(spawnInfallingStar(engine, createSeededRng(3))).toBe(true);
    for (let i = 0; i < 60 * 12; i++) engine.update(1 / 60);
    expect(engine.bodies.some((b) => b.active && b.kind === 'star')).toBe(false);

    // Old debris stays gas until gravity takes it in: merging and capture lose no mass.
    const hole = engine.bodies.find((b) => b.active && b.kind === 'black_hole')!;
    const gas = () => {
      let sum = 0;
      for (let i = 0; i < engine.particles.count; i++) {
        if (engine.particles.flags[i] & PARTICLE_FLAG_ALIVE) sum += engine.particles.mass[i];
      }
      return sum;
    };
    const before = hole.mass + gas();
    for (let i = 0; i < 60 * 20; i++) engine.update(1 / 60);
    expect(hole.mass + gas()).toBeCloseTo(before, 4);
  }, 60_000);
});

/** Parcels that survive `seconds`: velocity Verlet, no gas forces; hole pulls hole by softened Newton. */
function flybyReference(engine: PhysicsEngine, seconds: number): number {
  const { G, c } = engine.config, p = engine.particles, dt = 1 / 480;
  const h = engine.bodies.filter((b) => b.active).map((b) => (
    { m: b.mass, rs: 2 * G * b.mass / c ** 2, x: [b.posX, b.posY, b.posZ], v: [b.velX, b.velY, b.velZ] }));
  const pull = (rs: number, r: number) => G / (r * Math.max(r - rs, 0.05 * rs) ** 2);
  const pair = () => {
    const d = h[1].x.map((x, k) => x - h[0].x[k]), f = G / Math.hypot(...d, engine.config.softening) ** 3;
    return [d.map((x) => x * f * h[1].m), d.map((x) => -x * f * h[0].m)];
  };
  const on = (q: Float64Array) => {
    let ax = 0, ay = 0, az = 0;
    for (const { m, rs, x } of h) {
      const dx = x[0] - q[0], dy = x[1] - q[1], dz = x[2] - q[2], f = m * pull(rs, Math.hypot(dx, dy, dz));
      ax += dx * f; ay += dy * f; az += dz * f;
    }
    q[6] = ax; q[7] = ay; q[8] = az;
  };
  let gas = Array.from({ length: p.count }, (_, i) => {
    const q = Float64Array.of(p.posX[i], p.posY[i], p.posZ[i], p.velX[i], p.velY[i], p.velZ[i], 0, 0, 0);
    on(q);
    return q;
  });
  let a = pair();
  for (let s = 0; s < seconds / dt; s++) {
    h.forEach((b, j) => b.v.forEach((_, k) => { b.v[k] += 0.5 * dt * a[j][k]; b.x[k] += dt * b.v[k]; }));
    a = pair();
    h.forEach((b, j) => b.v.forEach((_, k) => { b.v[k] += 0.5 * dt * a[j][k]; }));
    gas = gas.filter((q) => {
      for (let k = 0; k < 3; k++) { q[3 + k] += 0.5 * dt * q[6 + k]; q[k] += dt * q[3 + k]; }
      on(q);
      for (let k = 0; k < 3; k++) q[3 + k] += 0.5 * dt * q[6 + k];
      return h.every(({ rs, x }) => Math.hypot(q[0] - x[0], q[1] - x[1], q[2] - x[2]) > 2 * rs);
    });
  }
  return gas.length;
}

describe('black holes act on each other and on the gas', () => {
  const holes = (engine: PhysicsEngine) => engine.bodies.filter((b) => b.active && b.kind === 'black_hole');

  // Gravitational-wave merger time grows as a^4 (Peters 1964). The bare binary scene (d = 19, masses 18 and 12) needs 5c^5 d^4 / (256 G^3 m1 m2 (m1+m2)) =
  // 1227 s. Gas with weight only shortens it; the binary's disks are test gas, which leaves the
  // waves alone, and the engine takes 1230 s (Peters is leading order). Hence 3 % of room.
  // The merger scene at d = 11.5 is about ten times sooner.
  it.each([['merger', 180], ['binary', 1264], ['tidal_collision', 1800]] as const)('%s: the pair spirals in and merges', (id, seconds) => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, id, 4000);
    const [a, b] = holes(engine);
    const mass = a.mass + b.mass;
    for (let i = 0; i < 60 * seconds && !engine.mergers; i++) engine.update(1 / 60);
    expect(engine.mergers).toBe(1);
    expect(holes(engine)).toHaveLength(1);
    // Gravitational waves carry a few percent of the mass away.
    expect(holes(engine)[0].mass).toBeGreaterThan(0.94 * mass);
    expect(holes(engine)[0].mass).toBeLessThan(mass + 2.5);
  }, 400_000);

  // The reference is computed here, apart from the engine: the same start, two holes and massless
  // parcels in the Paczynski-Wiita potential (arXiv:0904.0913), capture at 2 r_s.
  it('a passing hole drags the other disk into a tail and swallows as much as the reference', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'tidal_collision', 4000);
    const p = engine.particles;
    // Test particles, as in the reference: gas with weight also feeds and grows the holes.
    p.mass.fill(1e-12);
    engine.config.enableGravitationalWaves = false;
    engine.initializeState();
    const kept = flybyReference(engine, 40);
    // Parcels of the first disk, followed by index.
    const own = Math.floor(4000 * 0.56);
    const spread = () => {
      const [a] = holes(engine);
      let torn = 0;
      for (let i = 0; i < own; i++) {
        if (!(p.flags[i] & PARTICLE_FLAG_ALIVE)) continue;
        if (Math.hypot(p.posX[i] - a.posX, p.posY[i] - a.posY, p.posZ[i] - a.posZ) > 20) torn++;
      }
      return torn / own;
    };
    expect(spread()).toBe(0);
    for (let i = 0; i < 60 * 40; i++) engine.update(1 / 60);
    expect(spread()).toBeGreaterThan(0.05);
    // What the reference loses is lost by the law. 3%: measured gap 0.9% (1904 and 1922 parcels),
    // from the gas forces of the engine, which the reference does not have.
    expect(Math.abs(p.aliveCount / kept - 1)).toBeLessThan(0.03);
  }, 120_000);

  it('viscosity makes disk gas drift inward and conserves momentum', () => {
    const drift = (alpha: number) => {
      const engine = new PhysicsEngine();
      loadScenePreset(engine, 'gargantua', 2000);
      engine.bodies[1].active = false;
      engine.config.viscosityAlpha = alpha;
      const before = engine.computeMetrics();
      for (let s = 0; s < 1200; s++) engine.step(engine.config.fixedDt);
      const p = engine.particles, bh = engine.bodies[0];
      let sum = 0;
      for (let i = 0; i < p.count; i++) {
        // A swallowed parcel counts at the capture radius, or the survivors would hide it.
        sum += p.flags[i] ? Math.hypot(p.posX[i] - bh.posX, p.posY[i] - bh.posY, p.posZ[i] - bh.posZ)
          : engine.config.absorptionRadiusMul * bh.radius;
      }
      const after = engine.computeMetrics();
      return { r: sum / p.count, dp: Math.abs(after.momentumMag - before.momentumMag) };
    };
    const viscous = drift(0.5);
    expect(viscous.r).toBeLessThan(drift(0).r - 0.1);
    expect(viscous.dp).toBeLessThan(1e-3);
  }, 60_000);

  it('a planet inside its Roche limit is torn into debris', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', 2000);
    engine.bodies[1].active = false;
    expect(spawnInfallingStar(engine, () => 0.5, 'planet')).toBe(true);
    const planet = engine.bodies.find((b) => b.active && b.kind === 'planet')!;
    for (let s = 0; s < 1800 && planet.active; s++) engine.step(engine.config.fixedDt);
    expect(planet.active).toBe(false);
  }, 60_000);

  it('black holes whose horizons touch are one at once and keep the momentum', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'binary', 2000);
    engine.particles.clear();
    const [a, b] = engine.bodies;
    const touch = a.radius + b.radius;
    const set = (h: typeof a, x: number, vz: number) => { h.posX = x; h.posY = 0; h.posZ = 0; h.velX = 0; h.velY = 0; h.velZ = vz; };
    set(a, -0.4 * touch, -0.6); set(b, 0.55 * touch, 0.9);
    engine.initializeState();
    const together = (a.mass * a.velZ + b.mass * b.velZ) / (a.mass + b.mass);
    engine.step(engine.config.fixedDt);
    expect(engine.mergers).toBe(1);
    const merged = engine.bodies.find((o) => o.active && o.kind === 'black_hole')!;
    expect(merged.velZ).toBeCloseTo(together, 2);
    expect(merged.velX).toBeCloseTo(0, 2);
  });

  it('changes the parcel count without restarting the scene', () => {
    const engine = new PhysicsEngine();
    for (const id of ['gargantua', 'binary', 'cloud'] as const) {
      loadScenePreset(engine, id, 4000);
      for (let s = 0; s < 60; s++) engine.step(engine.config.fixedDt);
      const p = engine.particles;
      const gas = () => {
        let n = 0, mass = 0;
        for (let i = 0; i < p.count; i++) if (p.flags[i]) { n++; mass += p.mass[i]; }
        return { n, mass };
      };
      const before = gas(), time = engine.simTime;
      const bodies = engine.bodies.map((b) => [b.posX, b.velX]);
      for (const target of [9000, 2500]) {
        engine.resizeGas(target);
        expect(gas().n).toBe(target);
        expect(gas().mass).toBeCloseTo(before.mass, 3);
      }
      expect(engine.simTime).toBe(time);
      expect(engine.bodies.map((b) => [b.posX, b.velX])).toEqual(bodies);
      for (let s = 0; s < 60; s++) engine.step(engine.config.fixedDt);
    }
  }, 60_000);

  it('gas advances every frame at slow time speed, not only at physics samples', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', 20_000);
    engine.config.timeScale = 0.35;
    const p = engine.particles;
    const shown = () => p.posX[7] + engine.gasLag * p.velX[7];
    const steps: number[] = [];
    let last = shown();
    for (let frame = 0; frame < 60; frame++) {
      engine.update(1 / 60);
      steps.push(Math.abs(shown() - last));
      last = shown();
    }
    expect(Math.min(...steps)).toBeGreaterThan(0.5 * Math.max(...steps));
  }, 60_000);

  it('reuses a dead slot before it grows and trims dead slots at the end', () => {
    const p = new ParticlePool(64);
    const born = () => {
      const i = p.acquireSlot(p.capacity);
      p.setParticle(i, 0, 0, 0, 0, 0, 0, 3000, 1);
      return i;
    };
    for (let k = 0; k < 10; k++) born();
    p.kill(3);
    p.kill(7);
    expect([born(), born(), born()]).toEqual([3, 7, 10]);
    for (const i of [8, 9, 10]) p.kill(i);
    expect(p.count).toBe(8);
    // Two slots taken before either is filled must differ.
    p.kill(1);
    const a = p.acquireSlot(p.capacity);
    const b = p.acquireSlot(p.capacity);
    expect(a).not.toBe(b);
  });

  it('colliding parcels keep momentum and spin but lose random motion and heat up', () => {
    const p = new ParticlePool(64);
    const rng = createSeededRng(5);
    for (let i = 0; i < 40; i++) {
      p.setParticle(i, 0.1 + 0.6 * rng(), 0.1 + 0.6 * rng(), 0.1 + 0.6 * rng(),
        2 + rng() - 0.5, rng() - 0.5, rng() - 0.5, 4000, 1e-4 * (1 + 20 * rng()));
    }
    const totals = () => {
      const t = [0, 0, 0, 0, 0, 0, 0];
      for (let i = 0; i < p.count; i++) {
        const m = p.mass[i], x = p.posX[i], y = p.posY[i], z = p.posZ[i];
        const u = p.velX[i], v = p.velY[i], w = p.velZ[i];
        [m * u, m * v, m * w, m * (y * w - z * v), m * (z * u - x * w), m * (x * v - y * u),
          m * (u * u + v * v + w * w)].forEach((q, k) => { t[k] += q; });
      }
      return t;
    };
    const before = totals();
    new GasCollisions(64).apply(p, 0.5);
    const after = totals();
    for (let k = 0; k < 6; k++) expect(after[k]).toBeCloseTo(before[k], 6);
    expect(after[6]).toBeLessThan(before[6]);
    expect(Math.max(...p.temp.subarray(0, 40))).toBeGreaterThan(4000);
  });

  it('collisions leave a smooth shearing flow alone', () => {
    const p = new ParticlePool(64);
    const rng = createSeededRng(9);
    for (let i = 0; i < 30; i++) {
      const x = 0.05 + 0.8 * rng(), y = 0.05 + 0.8 * rng(), z = 0.05 + 0.8 * rng();
      p.setParticle(i, x, y, z, 1 - 2 * y, 0.5 * x, 0.3 * z, 4000, 1e-4);
    }
    const before = [...p.velX.subarray(0, 30)];
    new GasCollisions(64).apply(p, 1);
    before.forEach((v, i) => expect(p.velX[i]).toBeCloseTo(v, 3));
  });

  it('disk parcels have their own masses with the same total', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', 20_000);
    const m = engine.particles.mass.subarray(0, engine.particles.count);
    const total = m.reduce((sum, v) => sum + v, 0);
    expect(total).toBeCloseTo(2.5, 2);
    expect(Math.max(...m)).toBeGreaterThan(20 * Math.min(...m));
  });

  it('a thrown star bends around the hole instead of flying straight', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', 2000);
    // A drag half as long as the distance, sideways, gives a near-circular orbit.
    const [vx, vy, vz] = engine.launchVelocity(24, 0, 0, 0, 0, 12);
    const hole = engine.bodies[0];
    const path = engine.predictTrajectory({ posX: 24, posY: 0, posZ: 0, velX: vx, velY: vy, velZ: vz, mass: 1.5 }, 600, 0.1);
    const end = [path[path.length - 3] - hole.posX, path[path.length - 1] - hole.posZ];
    const r = Math.hypot(end[0], end[1]);
    expect(r).toBeGreaterThan(12);
    expect(r).toBeLessThan(40);
    expect(Math.abs(Math.atan2(end[1], end[0]))).toBeGreaterThan(1);
  });

  it('a thrown star follows the path that the preview draws', () => {
    const engine = new PhysicsEngine();
    engine.config.enableTidalDisruption = false;
    const look = { colorTemp: 6000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 2.6, diskOuterMul: 9.5, spin: 0 };
    const hole = engine.addBody({ ...look, name: 'hole', kind: 'black_hole', mass: 25, radius: 2, posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0 })!;
    const [vx, vy, vz] = engine.launchVelocity(10, 0, 0, 0, 0, 5);
    const path = engine.predictTrajectory({ posX: 10, posY: 0, posZ: 0, velX: vx, velY: vy, velZ: vz, mass: 0.5, kind: 'star' }, 80, 0.1);
    const star = engine.addBody({ ...look, name: 'star', kind: 'star', mass: 0.5, radius: 1, posX: 10, posY: 0, posZ: 0, velX: vx, velY: vy, velZ: vz })!;
    let nearest = Infinity;
    for (let i = 1; i <= 80; i++) {
      for (let s = 0; s < 12; s++) engine.step(engine.config.fixedDt);
      expect(Math.hypot(star.posX - path[3 * i], star.posZ - path[3 * i + 2])).toBeLessThan(0.3);
      nearest = Math.min(nearest, Math.hypot(star.posX - hole.posX, star.posZ - hole.posZ));
    }
    // A drag half as long as the distance gives a circular orbit, also near the hole.
    expect(nearest).toBeGreaterThan(9);
  });

  it('the first hole thrown into a cloud keeps its throw', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'cloud', 500);
    const [vx, vy, vz] = engine.launchVelocity(10, 0, 0, 0, 0, 20, 12);
    const path = engine.predictTrajectory(
      { posX: 10, posY: 0, posZ: 0, velX: vx, velY: vy, velZ: vz, mass: 12, kind: 'black_hole' }, 100, 0.1);
    expect(Math.abs(path[path.length - 1])).toBeGreaterThan(10);
    const hole = engine.addBody({ name: 'b', kind: 'black_hole', mass: 12, radius: 1, posX: 10, posY: 0, posZ: 0,
      velX: vx, velY: vy, velZ: vz, colorTemp: 6800, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0,
      diskInnerMul: 2.6, diskOuterMul: 9.5, spin: 0.8 })!;
    engine.recentre();
    expect(hole.velZ).toBeCloseTo(vz, 9);
  });

  it('a hole clicked next to one member of a pair orbits that member', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'tidal_collision', 500);
    const [a] = engine.bodies;
    // 4 units from the first core, far inside its Hill sphere.
    const [vx, vy, vz] = engine.launchVelocity(a.posX - 4, a.posY, a.posZ, 0, 0, 0, 3);
    const v = circularOrbitalSpeed(a.mass + 3, 4, engine.config.G, engine.config.c, false, true);
    expect(Math.hypot(vx - a.velX, vy - a.velY, vz - a.velZ)).toBeCloseTo(v, 6);
  });

  it('a disk added after parcels died takes each free slot once', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', 6000);
    const p = engine.particles;
    for (let i = 0; i < 100; i++) p.kill(i);
    const before = p.aliveCount;
    const hole = { ...engine.bodies[0], name: 'b', mass: 12, radius: 1, posX: -30 };
    const added = addDiskAround(engine, engine.addBody(hole)!, createSeededRng(3));
    expect(added).toBeGreaterThan(100);
    expect(p.aliveCount).toBe(before + added);
  });

  it('a clicked hole swings around on an ellipse and pulls gas off the first disk', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', 6000);
    engine.bodies[1].active = false;
    const main = engine.bodies[0];
    const [vx, vy, vz] = engine.launchVelocity(-30, 0, 0, 0, 0, 0, 12);
    const other = engine.addBody({ name: 'b', kind: 'black_hole', mass: 12, radius: 1, posX: -30, posY: 0, posZ: 0,
      velX: vx, velY: vy, velZ: vz, colorTemp: 6800, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0,
      diskInnerMul: 2.6, diskOuterMul: 9.5, spin: 0.8 })!;
    const own = engine.particles.count;
    addDiskAround(engine, other, createSeededRng(3));
    engine.recentre();
    expect(Math.abs(main.mass * main.velZ + other.mass * other.velZ)).toBeLessThan(1e-9);
    const p = engine.particles;
    const gap = () => Math.hypot(main.posX - other.posX, main.posY - other.posY, main.posZ - other.posZ);
    let nearest = gap(), swept = 0, last = Math.atan2(other.posZ - main.posZ, other.posX - main.posX);
    for (let s = 0; s < 90 * 120; s++) {
      engine.step(engine.config.fixedDt);
      nearest = Math.min(nearest, gap());
      const angle = Math.atan2(other.posZ - main.posZ, other.posX - main.posX);
      swept += Math.atan2(Math.sin(angle - last), Math.cos(angle - last));
      last = angle;
    }
    expect(engine.mergers).toBe(0);
    expect(nearest).toBeGreaterThan(4);
    expect(nearest).toBeLessThan(14);
    expect(Math.abs(swept)).toBeGreaterThan(Math.PI);
    let taken = 0;
    for (let i = 0; i < own; i++) {
      if (!(p.flags[i] & 1)) continue;
      const d = (h: typeof main) => Math.hypot(p.posX[i] - h.posX, p.posY[i] - h.posY, p.posZ[i] - h.posZ);
      if (d(other) < d(main)) taken++;
    }
    expect(taken).toBeGreaterThan(own * 0.03);
  }, 120_000);
});
