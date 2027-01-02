import type { MassiveBody } from './types.ts';

/**
 * Who takes the gas that the card counted under this id: the counts are only frames old. A hole that
 * merged away leaves it to the heaviest hole. A star or planet that is gone (merged, torn,
 * swallowed) leaves it to the body nearest to where it was.
 */
export function gasHeir(bodies: readonly MassiveBody[], id: number): MassiveBody | undefined {
  const named = bodies.find((b) => b.id === id);
  if (named?.active) return named;
  if (!named || named.kind === 'black_hole') {
    return bodies.filter((b) => b.active && b.kind === 'black_hole').sort((a, b) => b.mass - a.mass)[0];
  }
  const far = (b: MassiveBody) => (b.posX - named.posX) ** 2 + (b.posY - named.posY) ** 2 + (b.posZ - named.posZ) ** 2;
  return bodies.filter((b) => b.active).sort((a, b) => far(a) - far(b))[0];
}

/** A body takes mass and its momentum: gas that falls into a hole or stays on a star or planet. */
export function gain(b: MassiveBody, mass: number, vx: number, vy: number, vz: number): void {
  const nextMass = b.mass + mass;
  b.velX = (b.velX * b.mass + vx * mass) / nextMass;
  b.velY = (b.velY * b.mass + vy * mass) / nextMass;
  b.velZ = (b.velZ * b.mass + vz * mass) / nextMass;
  // Same mean density, as for the gas a star loses. A hole gets its radius from `accrete`.
  b.radius *= Math.cbrt(nextMass / b.mass);
  b.mass = nextMass;
}
