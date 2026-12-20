import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { PARTICLE_FLAG_ALIVE } from './particlePool.ts';
import { loadScenePreset } from '../scenes/presets.ts';
import { schwarzschildRadius } from './types.ts';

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
    // Note: particle is accelerated by BH during the brief infall before capture (test particle doesn't pull BH back),
    // so test direct capture momentum transfer when starting inside 1.05 R_s:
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

    loadScenePreset(engine, 'binary', 30_000);
    // Add 2 extra massive bodies to have exactly 4 massive bodies
    engine.addBody({
      name: 'Companion Star 1',
      kind: 'star',
      mass: 0.5,
      radius: 0.6,
      posX: 0,
      posY: 0,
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
      posY: 0,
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

    // Warm up JIT
    for (let w = 0; w < 10; w++) {
      engine.step(1 / 120);
    }

    const runs = 30;
    const t0 = performance.now();
    for (let r = 0; r < runs; r++) {
      engine.step(1 / 120);
    }
    const elapsedMs = (performance.now() - t0) / runs;
    console.log(`[Gate 1.3] CPU perf (30,000 particles + 4 bodies): ${elapsedMs.toFixed(3)} ms/step`);

    expect(elapsedMs).toBeLessThan(4.0);
  });

  it('4. All 3 analytical presets initialize cleanly without NaN or instant collapse', () => {
    const engine = new PhysicsEngine();
    for (const id of ['gargantua', 'binary', 'tidal_collision'] as const) {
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
