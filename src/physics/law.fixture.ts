import type { PhysicsEngine } from './engine.ts';

/** A black hole with the disk settings the law tests do not care about. */
export function hole(e: PhysicsEngine, mass: number, x: number, vz: number) {
  return e.addBody({
    name: 'hole', kind: 'black_hole', mass, radius: 1, posX: x, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: vz,
    colorTemp: 6000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 2.6, diskOuterMul: 9, spin: 0.8,
  })!;
}
