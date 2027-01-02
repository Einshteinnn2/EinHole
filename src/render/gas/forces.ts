/** What pulls the gas of the card, and the settings of its law. */
export interface GasHole {
  id?: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  mass: number; rs: number;
  /** α of this hole's disk; without it the model's. */
  viscosity?: number;
  /** Spin axis of the hole's disk and its outer edge in Rs, for the feed. */
  disk?: readonly [x: number, y: number, z: number, outer: number];
}

/** A star or planet: it pulls the gas, and gas that reaches its surface stays there. */
export interface GasBody {
  id?: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  mass: number; radius: number;
}

/** The settings of the force law that the user can change. */
export interface GasModel { newtonian: boolean; viscosity: number; pressure?: number; feed?: boolean; ringSupply?: number; softening?: number; G?: number }
