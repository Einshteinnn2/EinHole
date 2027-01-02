/**
 * The hidden copy of the card gas. Where the graphics card draws and counts the gas, the engine does
 * not step it. The copy comes back around the holes when the card leaves.
 */
import { norm } from './types.ts';
import { barycentre, hillOwner, type Frame } from './gasPool.ts';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_ASLEEP, SUPPLIED_GAS, type ParticlePool } from './particlePool.ts';
import type { MassiveBody } from './types.ts';

type Slept = Frame & { id: number; mass: number };

export class SleptGas {
  private held: Slept[] | null = null;
  /** Mass that the card moved from the gas to bodies, still in the sleeping copy. */
  private taken = 0;
  /** Mass that fell into holes, not yet a whole parcel in the tally. */
  private fallen = 0;

  get asleep(): boolean {
    return this.held !== null;
  }

  clear(): void {
    this.held = null;
    this.taken = this.fallen = 0;
  }

  /** Every parcel of the disks and the supply stops where it is; torn gas does not sleep. */
  sleep(holes: readonly MassiveBody[], p: ParticlePool): void {
    this.held = holes.map((b) => ({ ...b }));
    for (let i = 0; i < p.count; i++) {
      if (p.flags[i] !== PARTICLE_FLAG_ALIVE) continue;
      p.flags[i] = PARTICLE_FLAG_ASLEEP;
      // The kick loop runs over every slot: a sleeping parcel must have none left.
      p.accX[i] = p.accY[i] = p.accZ[i] = 0;
    }
  }

  /**
   * The card saw `mass` fall, of which `weighed` now adds to a body. Returns the whole parcels of
   * fallen mass for the tally: the engine did not see this gas fall.
   */
  fell(mass: number, weighed: number, parcelMass: number): number {
    if (!this.held || !parcelMass) return 0;
    this.taken += weighed;
    this.fallen += mass;
    const parcels = Math.floor(this.fallen / parcelMass + 1e-6);
    this.fallen -= parcels * parcelMass;
    return parcels;
  }

  /**
   * Give the gas back: gas inside a hole's region moves with that hole, the rest with the common
   * centre. The mass that the bodies took leaves with the parcels nearest to a body.
   */
  wake(bodies: readonly MassiveBody[], p: ParticlePool, spare?: ReadonlySet<number>): boolean {
    const slept = this.held;
    if (!slept) return false;
    this.held = null;
    const holes = bodies.filter((b) => b.active && b.kind === 'black_hole').sort((a, b) => b.mass - a.mass);
    // A hole that merged away left its gas to the heaviest one.
    const now = slept.map((then) => holes.find((b) => b.id === then.id) ?? holes[0]);
    const pairThen = barycentre(slept), pairNow = barycentre([...new Set(now.filter(Boolean))]);
    const takers = bodies.filter((b) => b.active);
    const weighing: { i: number; near: number }[] = [];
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
      // A disk thrown in since is not yet on the card: the card took nothing from it.
      if (this.taken > 0 && p.donor[i] !== SUPPLIED_GAS && !spare?.has(i)) {
        const near = Math.min(...takers.map((b) =>
          norm(p.posX[i] - b.posX, p.posY[i] - b.posY, p.posZ[i] - b.posZ)));
        weighing.push({ i, near });
      }
    }
    for (const { i } of weighing.sort((a, b) => a.near - b.near)) {
      if (this.taken < p.mass[i] / 2) break;
      this.taken -= p.mass[i];
      p.kill(i);
    }
    p.density.fill(-1);
    return true;
  }
}
