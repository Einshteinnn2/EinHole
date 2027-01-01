/**
 * @law A hole in a binary keeps a disk only between its innermost stable orbit, 3 rs
 *      (Paczynski-Wiita and Schwarzschild), and the tidal truncation radius. Relativistic
 *      simulations give the latter as 0.3 a for equal masses (Bowen et al. 2018); the mass
 *      ratio scales it as Eggleton's Roche lobe. A disk is seeded inside that radius. The ring
 *      around both holes starts near 2 a (Artymowicz & Lubow). The margins are our choice:
 *      1.4 over the stable orbit (at 1 no disk can exist) and 1.7 a for the ring.
 * Source: https://doi.org/10.3847/2041-8213/aaa756 (Bowen et al. 2018, mini-disks near merger)
 * Source: https://arxiv.org/abs/2102.06712 (Paschalidis et al. 2021, mini-disks need room)
 * Source: https://doi.org/10.1086/160960 (Eggleton 1983, radii of Roche lobes)
 * Source: https://doi.org/10.1086/173679 (Artymowicz & Lubow 1994, the cavity of a circumbinary ring)
 */
import { describe, expect, it } from 'vitest';
import { PhysicsEngine } from '../physics/engine.ts';
import { loadScenePreset } from './presets.ts';

type Body = PhysicsEngine['bodies'][number];
/** Tidal truncation radius of the disk of `hole`: 0.3 a for equal masses. */
const truncation = (hole: Body, other: Body, a: number) => (0.3 * a * lobe(hole.mass / other.mass)) / lobe(1);

/** Eggleton's Roche lobe radius over the separation, q = own mass / other mass. */
const lobe = (q: number) => (0.49 * q ** (2 / 3)) / (0.6 * q ** (2 / 3) + Math.log(1 + q ** (1 / 3)));

function binary() {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'binary', 10_000);
  const [one, two] = engine.bodies;
  const a = Math.hypot(one.posX - two.posX, one.posY - two.posY, one.posZ - two.posZ);
  return { engine, one, two, a };
}

describe('Binary scene', () => {
  it('leaves each hole room for its own disk', () => {
    const { one, two, a } = binary();
    for (const [hole, other] of [[one, two], [two, one]]) {
      expect(truncation(hole, other, a)).toBeGreaterThan(1.4 * 3 * hole.radius);
    }
  });

  it('seeds each disk between the stable orbit and the tidal radius', () => {
    const { engine, one, two, a } = binary();
    const p = engine.particles;
    // The preset order: ring 50 %, disk of the first hole 28 %, then the second disk.
    const disks = [[one, two, p.count * 0.5, p.count * 0.78], [two, one, p.count * 0.78, p.count]] as const;
    for (const [hole, other, from, to] of disks) {
      let near = Infinity;
      let far = 0;
      for (let i = from; i < to; i++) {
        const r = Math.hypot(p.posX[i] - hole.posX, p.posZ[i] - hole.posZ);
        near = Math.min(near, r);
        far = Math.max(far, r);
      }
      expect(near).toBeGreaterThan(3 * hole.radius);
      expect(far).toBeLessThan(truncation(hole, other, a));
    }
  });

  it('starts the ring around both outside the cavity of the pair', () => {
    const { engine, one, two, a } = binary();
    const p = engine.particles;
    const total = one.mass + two.mass;
    const cx = (one.posX * one.mass + two.posX * two.mass) / total;
    const cz = (one.posZ * one.mass + two.posZ * two.mass) / total;
    // The preset puts the ring first: half of the parcels.
    let inner = Infinity;
    for (let i = 0; i < p.count / 2; i++) inner = Math.min(inner, Math.hypot(p.posX[i] - cx, p.posZ[i] - cz));
    expect(inner).toBeGreaterThan(1.7 * a);
  });
});
