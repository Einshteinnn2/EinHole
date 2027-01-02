import type { PhysicsEngine } from './engine.ts';

/** A black hole with the disk settings the law tests do not care about. */
export function hole(e: PhysicsEngine, mass: number, x: number, vz: number) {
  return e.addBody({
    name: 'hole', kind: 'black_hole', mass, radius: 1, posX: x, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: vz,
    colorTemp: 6000, diskNormalX: 0, diskNormalY: 1, diskNormalZ: 0, diskInnerMul: 2.6, diskOuterMul: 9, spin: 0.8,
  })!;
}

/** Puts the pair of the one-hole scene on a diving orbit: pericentre 6, inside the tidal radius of 6.4. */
export function dive(engine: PhysicsEngine) {
  const states = [
    [-0.3413647757458944, -0.07304902212253242, 0.10978473581213304, 0.021319365507353805, -0.017952382557493627, -0.020365144012805387],
    [15.51658071572247, 3.3204100964787457, -4.9902152641878645, -0.9690620685160819, 0.816017388976983, 0.9256883642184265],
  ];
  states.forEach(([posX, posY, posZ, velX, velY, velZ], i) =>
    Object.assign(engine.bodies[i], { posX, posY, posZ, velX, velY, velZ }));
}
