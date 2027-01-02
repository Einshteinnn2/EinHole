import type { PhysicsEngine } from '../../physics/engine.ts';
import { PARTICLE_FLAG_ALIVE, PARTICLE_FLAG_TIDAL, SUPPLIED_GAS } from '../../physics/particlePool.ts';

/** Floats per GPU parcel: position, alive flag, velocity, signed mass (MOVE). */
export const GAS_STRIDE = 8;
/** Gas parcels of the full picture, and the fewest a device gets: the gas is always there. */
export const FULL = 100_000;
export const FEWEST = 25_000;
/** Arc along its own orbit over which a parent parcel is spread, radians. */
const SPREAD = 0.24;

/** CPU parcels that the card's gas stands for: alive, not torn. */
function diskParcels(engine: PhysicsEngine): number[] {
  engine.wakeGas();
  const { count, flags } = engine.particles;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    if (flags[i] & PARTICLE_FLAG_ALIVE && !(flags[i] & PARTICLE_FLAG_TIDAL)) out.push(i);
  }
  return out;
}

/**
 * `count` children of the parents, written from parcel `at`. Each child is its parent turned along
 * the parent's own orbit about the hole that pulls it most, so radius, speed and orbital plane stay
 * the same.
 */
function spread(engine: PhysicsEngine, parents: readonly number[], out: Float32Array, at: number, count: number,
  random: () => number, back = 0): void {
  const p = engine.particles;
  const holes = engine.bodies.filter((b) => b.active && b.kind === 'black_hole');
  if (!parents.length || !holes.length) return;
  for (let k = 0; k < count; k++) {
    // Spread the children evenly over the parents: every disk keeps its share of the mass.
    const i = parents[Math.floor((k * parents.length) / count)];
    let owner = holes[0], pull = 0;
    for (const h of holes) {
      const strength = h.mass / ((h.posX - p.posX[i]) ** 2 + (h.posY - p.posY[i]) ** 2 + (h.posZ - p.posZ[i]) ** 2);
      if (strength > pull) { pull = strength; owner = h; }
    }
    const rx = p.posX[i] - owner.posX, ry = p.posY[i] - owner.posY, rz = p.posZ[i] - owner.posZ;
    const vx = p.velX[i] - owner.velX, vy = p.velY[i] - owner.velY, vz = p.velZ[i] - owner.velZ;
    let nx = ry * vz - rz * vy, ny = rz * vx - rx * vz, nz = rx * vy - ry * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length; ny /= length; nz /= length;
    const angle = (random() - 0.5) * SPREAD;
    const c = Math.cos(angle), s = Math.sin(angle);
    // Rotation in the orbital plane: r and v are both normal to n.
    out.set([
      owner.posX - back * owner.velX + c * rx + s * (ny * rz - nz * ry),
      owner.posY - back * owner.velY + c * ry + s * (nz * rx - nx * rz),
      owner.posZ - back * owner.velZ + c * rz + s * (nx * ry - ny * rx),
      1,
      owner.velX + c * vx + s * (ny * vz - nz * vy),
      owner.velY + c * vy + s * (nz * vx - nx * vz),
      owner.velZ + c * vz + s * (nx * vy - ny * vx),
      // The parent's mass over its children; below zero for supplied gas, which weighs nothing.
      (p.donor[i] === SUPPLIED_GAS ? -1 : 1) * p.mass[i] * parents.length / count,
    ], (at + k) * GAS_STRIDE);
  }
}

/** GPU parcels from the CPU disk parcels. */
export function seedGas(engine: PhysicsEngine, count: number, random: () => number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(count * GAS_STRIDE);
  spread(engine, diskParcels(engine), out, 0, count, random);
  return out;
}

/**
 * The card's parcels after a hole was thrown in (engine.thrown): the gas stays where the card has
 * it, takes the boost of recentre(), and makes room for the disk of the new hole. `denser` is the
 * factor by which the card already scales every mass (the gas slider). The card's gas stopped
 * `wait` seconds of scene time ago: the new disk is placed at that moment too.
 */
export function carryGas(engine: PhysicsEngine, card: Float32Array, thermal: Float32Array, denser: number,
  random: () => number, wait = 0): { data: Float32Array<ArrayBuffer>; thermal: Float32Array<ArrayBuffer> } {
  const count = card.length / GAS_STRIDE;
  const parents = diskParcels(engine);
  const young = parents.filter((i) => engine.thrown.slots.has(i));
  const children = young.length ? Math.round((count * young.length) / parents.length) : 0;
  const live: number[] = [];
  const total = [0, 0];
  for (let k = 0; k < count; k++) {
    if (!card[k * GAS_STRIDE + 3]) continue;
    live.push(k);
    const mass = card[k * GAS_STRIDE + 7];
    total[+(mass < 0)] += mass;
  }
  // Too many: every n-th old parcel goes, and the others take its mass (weighing and test gas apart).
  const keep = Math.min(live.length, count - children);
  // Each sign keeps its own share and at least one parcel, so that neither mass is lost.
  const thin = (from: number[], to: number) =>
    from.filter((_, j) => Math.floor(((j + 1) * to) / from.length) > Math.floor((j * to) / from.length));
  const test = live.filter((k) => card[k * GAS_STRIDE + 7] < 0);
  const tests = test.length && Math.max(1, Math.round((keep * test.length) / live.length));
  const survivors = [...thin(live.filter((k) => !(card[k * GAS_STRIDE + 7] < 0)), keep - tests), ...thin(test, tests)];
  const kept = [0, 0];
  for (const k of survivors) kept[+(card[k * GAS_STRIDE + 7] < 0)] += card[k * GAS_STRIDE + 7];
  const data = new Float32Array(count * GAS_STRIDE), heat = new Float32Array(count * 4);
  const { vx, vy, vz } = engine.thrown;
  survivors.forEach((k, at) => {
    data.set(card.subarray(k * GAS_STRIDE, (k + 1) * GAS_STRIDE), at * GAS_STRIDE);
    heat.set(thermal.subarray(k * 4, (k + 1) * 4), at * 4);
    const o = at * GAS_STRIDE;
    data[o + 4] -= vx; data[o + 5] -= vy; data[o + 6] -= vz;
    const side = +(data[o + 7] < 0);
    data[o + 7] *= total[side] / (kept[side] || 1);
  });
  // A dead place stays dead unless the new disk needs it; the donor gives it back with its mass.
  let free = survivors.length + children;
  for (let k = 0; k < count && free < count; k++) {
    if (!card[k * GAS_STRIDE + 3]) data.set(card.subarray(k * GAS_STRIDE, (k + 1) * GAS_STRIDE), free++ * GAS_STRIDE);
  }
  spread(engine, young, data, survivors.length, children, random, wait);
  // Parents get a child more or less than their share: the new disk keeps its exact mass.
  let want = 0, got = 0;
  for (const i of young) want += engine.particles.mass[i];
  for (let k = 0; k < children; k++) got += Math.abs(data[(survivors.length + k) * GAS_STRIDE + 7]);
  for (let k = 0; k < children; k++) data[(survivors.length + k) * GAS_STRIDE + 7] *= want / got / denser;
  engine.gasReloaded();
  return { data, thermal: heat };
}
