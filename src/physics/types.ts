import { orbitSpeed } from './laws.ts';

export type BodyKind = 'black_hole' | 'star' | 'planet';

export interface MassiveBody {
  id: number;
  name: string;
  kind: BodyKind;
  mass: number;
  /** Schwarzschild radius R_s for black_hole, physical radius for star/planet */
  radius: number;
  posX: number;
  posY: number;
  posZ: number;
  velX: number;
  velY: number;
  velZ: number;
  accX: number;
  accY: number;
  accZ: number;
  /** Effective blackbody temperature in Kelvin (star surface or disk base temp) */
  colorTemp: number;
  /** Unit normal vector of the accretion disk plane (for black_hole) */
  diskNormalX: number;
  diskNormalY: number;
  diskNormalZ: number;
  /** Inner and outer accretion disk radii in multiples of R_s */
  diskInnerMul: number;
  diskOuterMul: number;
  /** This hole's own disk settings; without them the disk takes the scene's. */
  diskTemperature?: number;
  viscosity?: number;
  /** Visual spin parameter (-1..1) for disk differential shear direction/speed */
  spin: number;
  /** Rotation of a merger remnant: the orbital angular momentum that the shed gas did not take. */
  angularMomentum?: [number, number, number];
  /** Transient flare energy boosted by particle absorption */
  flareEnergy: number;
  /** Count of absorbed gas parcels */
  absorbedCount: number;
  active: boolean;
}

/** Principal axis toward the dominant hole and quasi-static tidal response. */
export interface TidalField {
  source: MassiveBody;
  x: number;
  y: number;
  z: number;
  stretch: number;
  distance: number;
  roche: number;
  gradient: number;
}

export interface PhysicsConfig {
  /** Gravitational constant G in simulation units */
  G: number;
  /** Speed of light c in simulation units (determines R_s = 2GM/c^2) */
  c: number;
  /** Small gravitational softening epsilon for massive-body pairs */
  softening: number;
  /** Enable Paczynski-Wiita pseudo-Newtonian potential near black holes (r_ISCO = 3 R_s) */
  usePaczynskiWiita: boolean;
  /** Absorption threshold in multiples of R_s (default 2: the marginally bound orbit) */
  absorptionRadiusMul: number;
  /** External gas supply: replaces swallowed gas and returns drained gas at the donor's rate */
  enableAccretionFeed: boolean;
  /** Enable tidal stripping of stars passing inside the Roche limit of a black hole */
  enableTidalDisruption: boolean;
  /** 2.5PN radiation reaction: black hole pairs lose orbital energy and spiral in. */
  enableGravitationalWaves: boolean;
  /** Shakura–Sunyaev α. Gas drifts inward at v_r = 1.5 α (H/r)² v_K. 0 = no viscosity. */
  viscosityAlpha: number;
  /** Fixed integration timestep for symplectic KDK Leapfrog */
  fixedDt: number;
  /** Maximum frame delta time to prevent spiral of death on tab switch */
  maxFrameDt: number;
  /** Simulation time scale multiplier (0.05 .. 10.0) */
  timeScale: number;
}

export type ImpulseMode = 'attract' | 'repel' | 'swirl' | 'directional';

export interface ImpulseParams {
  x: number;
  y: number;
  z: number;
  radius: number;
  strength: number;
  mode: ImpulseMode;
  dirX?: number;
  dirY?: number;
  dirZ?: number;
  axisX?: number;
  axisY?: number;
  axisZ?: number;
}

export interface SystemMetrics {
  /** Total mechanical energy of massive bodies (K + U) */
  totalEnergy: number;
  kineticEnergy: number;
  potentialEnergy: number;
  initialEnergy: number;
  /** |E - E0| / max(|E0|, 1e-12) */
  relativeEnergyDrift: number;
  /** Total linear momentum of massive bodies + active gas parcels */
  momentumX: number;
  momentumY: number;
  momentumZ: number;
  momentumMag: number;
  absorbedTotal: number;
  activeParticles: number;
  simTime: number;
  stepCount: number;
}

export const DEFAULT_PHYSICS_CONFIG: PhysicsConfig = {
  G: 1.0,
  c: 5.0,
  softening: 0.05,
  usePaczynskiWiita: true,
  absorptionRadiusMul: 2,
  enableAccretionFeed: false,
  enableTidalDisruption: true,
  enableGravitationalWaves: false,
  viscosityAlpha: 0,
  fixedDt: 1 / 120,
  maxFrameDt: 0.05,
  timeScale: 1.0,
};

/** Recycling boundary in world units, independent of the decorative sky. */
export const SCENE_RADIUS = 1000;
/** Length of a vector. Not Math.hypot: it is several times slower, and the step calls this per parcel. */
export const norm = (x: number, y: number, z = 0) => Math.sqrt(x * x + y * y + z * z);
export const MAX_MASSIVE_BODIES = 16;
/** Seconds after which torn gas counts as old and close parcels of it may merge (our choice). */
export const DEBRIS_LIFE = 22;
/** Number of old torn parcels above which they are merged (our choice, about 1 ms of physics). */
export const DEBRIS_BUDGET = 2000;
/** Aspect ratio H/r of a hot, thick accretion flow. */
export const DISK_ASPECT = 0.3;
/** H/r of the disks around a pair: the value of the reference runs (Farris et al. 2014,
 *  doi 10.1088/0004-637X/783/2/134). */
export const PAIR_DISK_ASPECT = 0.1;
/** Donor's transfer per second, as a share of the gas parcels; our choice (ringSupply.law.test.ts). */
export const DONOR_RATE = 0.005;
/** Where the common ring of two holes hands gas to gravity, in separations: the current one, at most the starting one. Our choice, not from a
 *  paper: the project's own calculation (ringSupply.law.test.ts) shows it feeds the holes. */
export const RING_SUPPLY_RADIUS = 1.5;
/** Beyond this many starting separations from the pair's centre the gas left the system and is
 *  supplied again. Our choice: outside the ring that the scene makes. */
export const RING_ESCAPE_RADIUS = 5;
export const MAX_PARTICLES = 50_000;
export const DEFAULT_PARTICLE_COUNT = 25_000;

export function schwarzschildRadius(mass: number, G: number, c: number): number {
  return (2 * G * mass) / (c * c);
}

/**
 * Analytical circular orbital speed around mass M at radius r.
 * Under Paczynski-Wiita: a = GM / (r - Rs)^2 = v^2 / r => v = sqrt(GM * r) / (r - Rs)
 * Under Newtonian: v = sqrt(GM / r)
 */
export function circularOrbitalSpeed(
  centralMass: number,
  r: number,
  G: number,
  c: number,
  usePaczynskiWiita: boolean,
  isBlackHole: boolean
): number {
  if (usePaczynskiWiita && isBlackHole) {
    const rs = schwarzschildRadius(centralMass, G, c);
    return rs <= 0 ? 0 : orbitSpeed(G * centralMass, rs, r);
  }
  return orbitSpeed(G * centralMass, 0, r);
}
