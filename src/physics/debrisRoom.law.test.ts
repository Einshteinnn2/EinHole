/**
 * @law A star torn by a hole becomes a stream of all its parcels (Rees 1988), at the largest gas
 *      setting too: the disk and the old merged debris never take the room of the next star.
 * Source: https://doi.org/10.1038/333523a0 (Rees 1988: the whole disrupted star becomes debris)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import { createSeededRng } from './rng.ts';
import { loadScenePreset, spawnInfallingStar } from '../scenes/presets.ts';
import { DEBRIS_BUDGET, MAX_PARTICLES } from './types.ts';

describe('room for torn stars', () => {
  it('a full pool of disk and old debris still holds a whole torn star', () => {
    const engine = new PhysicsEngine(), p = engine.particles;
    loadScenePreset(engine, 'gargantua', MAX_PARTICLES);
    engine.config.enableAccretionFeed = true;
    // Old debris that no merge can join (far apart), half as much again as its budget.
    for (let k = 0; k < 1.5 * DEBRIS_BUDGET; k++) {
      const i = p.acquireSlot(p.capacity), r = 60 + k * 0.02, a = k * 2.4, v = Math.sqrt(engine.bodies[0].mass / r);
      p.setParticle(i, r * Math.cos(a), 0, r * Math.sin(a), -v * Math.sin(a), 0, v * Math.cos(a), 4000, 1e-5);
      p.flags[i] |= 2;
      p.age[i] = 100;
    }
    engine.initializeState();
    for (let i = 0; i < p.count; i++) if (p.flags[i] & 2) p.age[i] = 100;
    const seed = createSeededRng(1);
    engine.bodies[1].active = false;
    spawnInfallingStar(engine, seed, 'star');
    const star = engine.bodies.find((b) => b.active && b.kind === 'star')!;
    // Thrown inward at 0.7 of its speed: the new pericentre lies inside the tidal radius.
    const [bh] = engine.bodies;
    star.velX = bh.velX + 0.7 * (star.velX - bh.velX);
    star.velY = bh.velY + 0.7 * (star.velY - bh.velY);
    star.velZ = bh.velZ + 0.7 * (star.velZ - bh.velZ);
    engine.initializeState();
    for (let i = 0; i < p.count; i++) if (p.flags[i] & 2) p.age[i] = 100;
    let torn = 0;
    for (let k = 0; k < 120 * 40 && star.active; k++) engine.step(1 / 120);
    for (let i = 0; i < p.count; i++) if (p.flags[i] & 2 && p.age[i] < 45) torn++;
    expect(star.active).toBe(false);
    expect(torn).toBeGreaterThan(2000);
  }, 300_000);
});
