/**
 * The counts of gas that MOVE takes out of the card: into holes, and onto stars and planets.
 * MOVE writes whole units of mass; the layout is here and in gas.wgsl.ts.
 */
import { MAX_MASSIVE_BODIES } from '../../physics/types.ts';

/** `mass` fell into a hole; `weighed` adds to the body's mass, with momentum p. */
export interface FallenGas { id: number; mass: number; weighed: number; px: number; py: number; pz: number }

/** Five counts per hole and the ring of a lone hole, then four per star or planet. */
export const SOLID_COUNTS = 21;
export const PUSH_COUNTS = SOLID_COUNTS + 4 * MAX_MASSIVE_BODIES;
/** Then three per hole and three per star or planet: the momentum that the gas gave it (RECOIL). */
export const FALLEN_INTS = PUSH_COUNTS + 3 * (4 + MAX_MASSIVE_BODIES);
/**
 * Counts of momentum: the mass of all the gas at unit speed. One count is then a velocity of 4e-9 of
 * the whole gas, and the counts hold a velocity of 8 of it between two readbacks.
 */
export const PUSH_COUNTS_PER_GAS = 2 ** 28;

export interface GasPush { id: number; px: number; py: number; pz: number }

/**
 * A body keeps its place in the counts: after a merger the counts on the way stay its own. A new body
 * gets a place never used, while there is one.
 */
export class Places {
  private readonly size: number;
  private held: number[] = [];

  constructor(size: number) {
    this.size = size;
    this.clear();
  }

  clear(): void {
    this.held = new Array<number>(this.size).fill(-1);
  }

  /** The place of each of these bodies. */
  take(ids: readonly number[]): number[] {
    return ids.map((id) => {
      let place = this.held.indexOf(id);
      if (place < 0) place = this.held.indexOf(-1);
      if (place < 0) place = this.held.findIndex((other) => !ids.includes(other));
      this.held[place] = id;
      return place;
    });
  }

  /** Whose counts are where. */
  ids(): number[] {
    return [...this.held];
  }
}

export function decodeFallen(n: Int32Array, unit: number, holes: readonly number[], solids: readonly number[]): FallenGas[] {
  const fell: FallenGas[] = [];
  holes.forEach((id, i) => {
    const [mass, weighed, px, py, pz] = Array.from(n.subarray(i * 5, i * 5 + 5), (x) => x * unit);
    if (mass) fell.push({ id, mass, weighed, px, py, pz });
  });
  solids.forEach((id, i) => {
    const at = SOLID_COUNTS + i * 4;
    const [weighed, px, py, pz] = Array.from(n.subarray(at, at + 4), (x) => x * unit);
    if (weighed) fell.push({ id, mass: 0, weighed, px, py, pz });
  });
  return fell;
}

/** `step`: the momentum of one count. */
export function decodePush(n: Int32Array, step: number, holes: readonly number[], solids: readonly number[]): GasPush[] {
  return [...holes, ...solids].flatMap((id, i) => {
    const at = PUSH_COUNTS + 3 * (i < holes.length ? i : 4 + i - holes.length);
    const [px, py, pz] = Array.from(n.subarray(at, at + 3), (x) => x * step);
    return px || py || pz ? [{ id, px, py, pz }] : [];
  });
}
