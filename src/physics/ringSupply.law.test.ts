/**
 * @law Gas from the inner side of a circumbinary disk enters the cavity by gravity alone.
 *      Test particles start on circles about the centre of mass with the Keplerian speed of the
 *      total mass (D'Orazio, Haiman & MacFadyen 2013, section 3.1.1). The start radius, 1.5
 *      separations, is our choice and not from that paper. It rests on the project's own
 *      calculation: at 2 separations no particle reaches a hole in one period.
 *      Reference, restricted three-body problem outside the engine, mass ratio 2:3, 4000
 *      particles: 49 % come within 0.3 separations of a hole in one binary period.
 *      Tolerance 0.2: the engine holes use the Paczynski-Wiita force and move inward.
 *      The same model treats the gas as test particles: it feeds the jets, and does not change the
 *      mass or the orbit of a hole.
 *      The stream supply of a single hole follows the same model. A real disk is far lighter
 *      than its hole: a heavier disk breaks up under its own gravity (Goodman 2003).
 * Source: https://doi.org/10.1093/mnras/stt1787
 *      The donor sets the transfer rate through its overflow, not the disk or the hole that takes
 *      the gas (Davis, Siess & Deschamps 2013, section 1; the stream: Lubow & Shu 1975). So gas
 *      comes back while the supply is on, also when nothing is swallowed. The rate, 0.5 % of the
 *      gas parcels per second, is our choice: the measured steady capture of the supplied scenes.
 *      The ring follows the current separation: the cavity of a coupled disk shrinks with the
 *      binary (Dittmann, Ryan & Miller 2023), and accretion declines only gradually, to about half,
 *      near the merger (Farris et al. 2014, H/r = 0.1, alpha = 0.1). Our choice: a coupled disk
 *      over the whole inspiral, with no decline. A pair that moved apart keeps the starting ring.
 * Source: https://doi.org/10.3847/2041-8213/acd183
 * Source: https://doi.org/10.1093/mnrasl/slu184
 * Source: https://doi.org/10.1046/j.1365-8711.2003.06241.x
 * Source: https://doi.org/10.1051/0004-6361/201220391
 * Source: https://doi.org/10.1086/153614
 */
import { describe, expect, it } from 'vitest';
import { loadScenePreset, SCENE_PRESETS, SUPPLIED_SCENES } from '../scenes/presets.ts';
import { PhysicsEngine } from './engine.ts';
import { copyAlongOrbit, regrid } from './gasPool.ts';
import { ringStream } from './supply.ts';
import { RING_SUPPLY_RADIUS } from './types.ts';
import { ParticlePool } from './particlePool.ts';

const COUNT = 2000;

function binary() {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'binary', COUNT);
  // The app switches the external supply on for the pair scenes.
  engine.config.enableAccretionFeed = true;
  engine.config.timeScale = 3;
  const [one, two] = engine.bodies;
  const total = one.mass + two.mass;
  const mean = (key: 'posX' | 'posZ' | 'velX' | 'velZ') => (one[key] * one.mass + two[key] * two.mass) / total;
  const a = Math.hypot(one.posX - two.posX, one.posZ - two.posZ);
  return { engine, one, two, total, a, mean };
}

describe('Gas supply of the common ring', () => {
  it('returns swallowed gas at 1.5 separations on a circle of the total mass', () => {
    const { engine, one, total, a, mean } = binary();
    const p = engine.particles;
    p.posX[0] = one.posX; p.posY[0] = one.posY; p.posZ[0] = one.posZ;
    p.velX[0] = one.velX; p.velY[0] = one.velY; p.velZ[0] = one.velZ;
    const before = p.aliveCount;
    engine.update(1 / 60);
    const x = p.posX[0] - mean('posX'), z = p.posZ[0] - mean('posZ');
    const vx = p.velX[0] - mean('velX'), vz = p.velZ[0] - mean('velZ');
    expect(p.aliveCount).toBe(before);
    expect(Math.hypot(x, z) / a).toBeCloseTo(1.5, 1);
    expect(Math.hypot(vx, vz) / Math.sqrt((engine.config.G * total) / Math.hypot(x, z))).toBeCloseTo(1, 1);
    // A circle, turning the way the pair turns.
    const [, two] = engine.bodies;
    const turn = Math.sign((two.posX - one.posX) * (two.velZ - one.velZ) - (two.posZ - one.posZ) * (two.velX - one.velX));
    expect((x * vx + z * vz) / (Math.hypot(x, z) * Math.hypot(vx, vz))).toBeCloseTo(0, 1);
    expect(Math.sign(x * vz - z * vx)).toBe(turn);
  });

  // The cavity of a coupled disk shrinks with the binary, so the returned gas follows the pair.
  // Gas that left is the gas past 5 starting separations, our choice.
  it('returns gas 1.5 current separations out after the pair has come closer', () => {
    const { engine, one, two, a, mean } = binary();
    const p = engine.particles;
    const put = (r: number) => {
      p.posX[0] = mean('posX') + r; p.posY[0] = 0; p.posZ[0] = mean('posZ');
      p.velX[0] = 0; p.velY[0] = 0; p.velZ[0] = 0;
      engine.update(1 / 60);
      return Math.hypot(p.posX[0] - mean('posX'), p.posZ[0] - mean('posZ')) / a;
    };
    const cx = mean('posX'), cz = mean('posZ');
    for (const body of [one, two]) {
      body.posX = cx + (body.posX - cx) / 3;
      body.posZ = cz + (body.posZ - cz) / 3;
    }
    expect(put(3 * a)).toBeCloseTo(3, 1);
    expect(put(6 * a)).toBeCloseTo(0.5, 1); // 1.5 × a third of the separation;
  });

  // A wider pair must not get its gas back past the escape radius, where it would be remade forever.
  it('returns gas no farther out than 1.5 starting separations when the pair has moved apart', () => {
    const { engine, one, two, a, mean } = binary();
    const p = engine.particles;
    const cx = mean('posX'), cz = mean('posZ');
    for (const body of [one, two]) {
      body.posX = cx + (body.posX - cx) * 4;
      body.posZ = cz + (body.posZ - cz) * 4;
    }
    p.posX[0] = mean('posX') + 6 * a; p.posY[0] = 0; p.posZ[0] = mean('posZ');
    p.velX[0] = 0; p.velY[0] = 0; p.velZ[0] = 0;
    engine.update(1 / 60);
    expect(Math.hypot(p.posX[0] - mean('posX'), p.posZ[0] - mean('posZ')) / a).toBeCloseTo(1.5, 1);
  });

  it('keeps supplied gas weightless: no pull on a hole, also after the gas is copied', () => {
    const recoil = (r: number) => {
      const { engine, one } = binary();
      const p = engine.particles;
      p.posX[0] = one.posX; p.posZ[0] = one.posZ; p.posY[0] = one.posY;
      engine.update(1 / 60);
      p.mass[0] = 1;
      p.posX[0] = one.posX + r; p.posY[0] = one.posY; p.posZ[0] = one.posZ;
      engine.update(1 / 60);
      return one.velX;
    };
    expect(recoil(3)).toBeCloseTo(recoil(-3), 6);

    const { engine, one } = binary();
    const p = engine.particles;
    for (let i = 0; i < p.count; i++) { p.posX[i] = one.posX; p.posY[i] = one.posY; p.posZ[i] = one.posZ; }
    engine.update(1 / 60);
    const supplied = p.donor.slice(0, p.count).filter((d) => d < 0).length;
    engine.resizeGas(2 * COUNT);
    expect(p.donor.slice(0, p.count).filter((d) => d < 0).length).toBeGreaterThan(1.5 * supplied);
  });

  it('counts the swallowed gas for the jet and adds no weight to the hole', () => {
    const { engine, one } = binary();
    const p = engine.particles;
    const drop = () => {
      p.posX[0] = one.posX; p.posY[0] = one.posY; p.posZ[0] = one.posZ;
      p.velX[0] = one.velX; p.velY[0] = one.velY; p.velZ[0] = one.velZ;
      engine.update(1 / 60);
    };
    // The first fall is gas of the scene; the slot then holds supplied gas.
    drop();
    const mass = one.mass, eaten = one.absorbedCount, power = engine.jetPower(one.id);
    drop();
    expect(one.absorbedCount).toBeGreaterThan(eaten);
    expect(engine.jetPower(one.id)).toBeGreaterThan(1.5 * power);
    expect(one.mass).toBe(mass);
  });

  it('adds no weight to a single hole through its supply stream', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', COUNT);
    engine.config.enableAccretionFeed = true;
    const bh = engine.bodies.find((b) => b.kind === 'black_hole')!;
    const p = engine.particles;
    const drop = () => {
      p.posX[0] = bh.posX; p.posY[0] = bh.posY; p.posZ[0] = bh.posZ;
      p.velX[0] = bh.velX; p.velY[0] = bh.velY; p.velZ[0] = bh.velZ;
      engine.update(1 / 60);
    };
    // The first fall is gas of the scene; the slot then holds supplied gas.
    drop();
    const mass = bh.mass, eaten = bh.absorbedCount;
    drop();
    expect(bh.absorbedCount).toBeGreaterThan(eaten);
    expect(bh.mass - mass).toBeLessThan(0.5 * p.mass[0]);
  });

  it.each(['gargantua', 'binary'] as const)('%s: the donor returns drained gas at its own rate, only while on', (scene) => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, scene, COUNT);
    const p = engine.particles;
    const run = (seconds: number) => { for (let i = 0; i < seconds * 30; i++) engine.update(1 / 30); };
    // Torn star gas adds parcels of its own.
    engine.config.enableTidalDisruption = false;
    engine.config.enableAccretionFeed = false;
    for (let i = p.count - 1; i >= 0; i -= 2) p.kill(i);
    const drained = p.aliveCount;
    run(2);
    expect(p.aliveCount).toBeLessThanOrEqual(drained);
    engine.config.enableAccretionFeed = true;
    const before = p.aliveCount, eaten = engine.suppliedMass;
    run(10);
    // 10 s at 0.5 % per second is 5 % of the parcels; captures return their own gas at once.
    expect((p.aliveCount - before) / COUNT).toBeGreaterThan(0.03);
    expect((p.aliveCount - before) / COUNT).toBeLessThan(0.07);
    expect(engine.suppliedMass).toBeGreaterThan(eaten);
  });

  // At the largest resolution a scene seeds less than the target, to leave slots for torn star gas.
  it.each(['gargantua', 'binary', 'merger'] as const)('%s at full resolution: the donor adds nothing to a full scene', (scene) => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, scene, engine.particles.capacity);
    engine.config.enableAccretionFeed = true;
    engine.config.enableTidalDisruption = false;
    const before = engine.particles.aliveCount;
    for (let i = 0; i < 15; i++) engine.update(1 / 30);
    expect(engine.particles.aliveCount).toBeLessThanOrEqual(before);
  });

  it('gives a returned parcel the mass of a disk parcel, not of what the slot held before', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', COUNT);
    engine.config.enableAccretionFeed = true;
    engine.config.enableTidalDisruption = false;
    const p = engine.particles;
    const mean = p.mass.slice(0, p.count).reduce((a, b) => a + b, 0) / p.count;
    p.mass[0] = 100 * mean;
    p.kill(0);
    for (let i = 1; i < p.count; i += 2) p.kill(i);
    for (let i = 0; i < 4; i++) engine.update(1 / 30);
    expect(p.flags[0]).toBe(1);
    expect(p.mass[0]).toBeLessThan(2 * mean);
  });

  it('returns disk parcels after a complete drain, also after the gas mass was changed', () => {
    const engine = new PhysicsEngine();
    loadScenePreset(engine, 'gargantua', COUNT);
    engine.config.enableAccretionFeed = true;
    engine.config.enableTidalDisruption = false;
    const p = engine.particles;
    const mean = p.mass.slice(0, p.count).reduce((a, b) => a + b, 0) / p.count;
    engine.scaleGasMass(3);
    for (let i = p.count - 1; i >= 0; i--) p.kill(i);
    // What a slot held before says nothing about a disk parcel.
    p.mass[0] = 1e-9;
    for (let i = 0; i < 30; i++) engine.update(1 / 30);
    expect(p.aliveCount).toBeGreaterThan(0);
    expect(p.mass[0] / (3 * mean)).toBeCloseTo(1, 5);
  });

  it('stops with the external supply switch: swallowed gas does not come back', () => {
    const { engine, one } = binary();
    engine.config.enableAccretionFeed = false;
    const p = engine.particles, before = p.aliveCount;
    p.posX[0] = one.posX; p.posY[0] = one.posY; p.posZ[0] = one.posZ;
    p.velX[0] = one.velX; p.velY[0] = one.velY; p.velZ[0] = one.velZ;
    engine.update(1 / 60);
    expect(p.aliveCount).toBeLessThan(before);
  });

  // The app takes its default of the external supply from this list.
  it('is on by default in the scenes with a ring and in the central hole scene only', () => {
    const ringed = SCENE_PRESETS.filter(({ id }) => {
      const engine = new PhysicsEngine();
      loadScenePreset(engine, id, 200);
      return engine.ringSupply > 0;
    }).map(({ id }) => id);
    expect(ringed).toEqual(['binary', 'merger']);
    expect([...SUPPLIED_SCENES].sort()).toEqual(['binary', 'gargantua', 'merger']);
  });

  it('ends with the pair: a hole added after the merger gets no ring', () => {
    const { engine, one, two } = binary();
    two.posX = one.posX + 0.1; two.posY = one.posY; two.posZ = one.posZ;
    two.velX = one.velX; two.velY = one.velY; two.velZ = one.velZ;
    engine.update(1 / 60);
    expect(engine.mergers).toBe(1);
    expect(engine.ringSupply).toBe(0);
  });

  it('lets about half of that gas reach a hole within one binary period', () => {
    const { engine, one, two, total, a, mean } = binary();
    engine.ringSupply = 0;
    const p = engine.particles, G = engine.config.G;
    const radius = 1.5 * a;
    for (let i = 0; i < p.count; i++) {
      const angle = (2 * Math.PI * i) / p.count, speed = Math.sqrt((G * total) / radius);
      p.posX[i] = mean('posX') + radius * Math.cos(angle); p.posY[i] = 0; p.posZ[i] = mean('posZ') + radius * Math.sin(angle);
      p.velX[i] = mean('velX') - speed * Math.sin(angle); p.velY[i] = 0; p.velZ[i] = mean('velZ') + speed * Math.cos(angle);
    }
    // The ring turns the same way as the pair.
    const turn = Math.sign((two.posX - one.posX) * (two.velZ - one.velZ) - (two.posZ - one.posZ) * (two.velX - one.velX));
    if (turn < 0) for (let i = 0; i < p.count; i++) {
      p.velX[i] = 2 * mean('velX') - p.velX[i]; p.velZ[i] = 2 * mean('velZ') - p.velZ[i];
    }
    engine.initializeState();
    const period = 2 * Math.PI * Math.sqrt(a ** 3 / (G * total));
    const fed = new Set<number>();
    while (engine.simTime < period) {
      engine.update(1 / 30);
      for (let i = 0; i < p.count; i++) {
        const near = [one, two].some((h) => Math.hypot(p.posX[i] - h.posX, p.posZ[i] - h.posZ) < 0.3 * a);
        if (near) fed.add(i);
      }
    }
    expect(fed.size / p.count).toBeGreaterThan(0.29);
    expect(fed.size / p.count).toBeLessThan(0.69);
  // About 4 s of computation, close to the 5 s default of the runner.
  }, 20_000);
});

describe('the gas pool resize without an engine', () => {
  it('keeps the total gas mass with fewer and with more parcels', () => {
    const p = new ParticlePool(64);
    for (let i = 0; i < 16; i++) p.setParticle(i, i + 1, 0, 0, 0, 0, 0, 3500, 0.1 * (i + 1));
    const total = () => {
      let sum = 0;
      for (let i = 0; i < p.count; i++) if (p.flags[i]) sum += p.mass[i];
      return sum;
    };
    const before = total();
    expect(regrid(p, 6, () => {})).toBe(true);
    expect(p.aliveCount).toBe(6);
    expect(total()).toBeCloseTo(before, 5);
    expect(regrid(p, 20, (from, slot) => copyAlongOrbit(p, from, slot, [], () => 0.25))).toBe(true);
    expect(p.aliveCount).toBe(20);
    expect(total()).toBeCloseTo(before, 5);
  });
});

describe('the ring supply law without an engine', () => {
  it('starts a parcel at the Keplerian speed of both masses about their centre', () => {
    const engine = new PhysicsEngine();
    const hole = (posX: number, mass: number) => engine.addBody({
      name: 'hole', kind: 'black_hole', mass, radius: 0, posX, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0,
      colorTemp: 6000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 3, diskOuterMul: 8, spin: 0,
    })!;
    const one = hole(-3, 2), two = hole(2, 3);
    const p = new ParticlePool(4);
    p.setParticle(0, 0, 0, 0, 0, 0, 0, 0, 0.25);
    expect(ringStream(p, 0, one, two, 5, engine.config.G, () => 0.5)).toBeCloseTo(0.25, 6);
    const r = Math.hypot(p.posX[0], p.posZ[0]);
    expect(r).toBeCloseTo(5 * RING_SUPPLY_RADIUS, 5);
    expect(Math.hypot(p.velX[0], p.velZ[0])).toBeCloseTo(Math.sqrt((engine.config.G * 5) / r), 5);
  });
});
