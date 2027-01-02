export interface RenderSettings {
  /** Visual multiplier for event horizon Schwarzschild radius (0.5 .. 2.0) */
  horizonScale: number;
  /** Accretion disk vertical thickness scale (0.3 .. 2.5) */
  diskThickness: number;
  /** Accretion disk temperature multiplier (0.5 .. 2.0) */
  diskTemperature: number;
  /** Accretion disk optical density (0.2 .. 2.5) */
  diskDensity: number;
  /** Relativistic Doppler beaming & redshift strength (0.0 .. 1.0) */
  dopplerStrength: number;
  /** Background galactic nebula & dust brightness (0.0 .. 2.5) */
  nebulaBrightness: number;
  /** Background pinpoint starfield brightness (0.0 .. 2.5) */
  starBrightness: number;
  /** Share of all light that the eye scatters into its veil (0 .. 0.5) */
  glareShare: number;
  /** Final ACES exposure (0.4 .. 2.2) */
  exposure: number;
  /** Vertical field of view in degrees (30 .. 90) */
  fov: number;
  /** Enable Dynamic Resolution Scaling for Pass 1 ray-marcher */
  drsEnabled: boolean;
  /** Minimum DRS resolution scale for Pass 1 (0.5 .. 1.0) */
  drsMinScale: number;
  /** Maximum DRS resolution scale for Pass 1 (0.5 .. 1.0) */
  drsMaxScale: number;
  /** Ray and particle resolution budget (0.5 .. 1.5) */
  detail: number;
  /** Test particle opacity (0.0 .. 1.5) */
  particleOpacity: number;
  /** Test particle sprite size multiplier (0.4 .. 2.5) */
  particleSize: number;
}

export interface AudioModulation {
  diskTurbulence: number;
  bloomBoost: number;
  fieldPulse: number;
}

export const DEFAULT_RENDER_SETTINGS: RenderSettings = {
  horizonScale: 1.0,
  diskThickness: 1.0,
  diskTemperature: 1.0,
  diskDensity: 1.0,
  dopplerStrength: 1.0,
  nebulaBrightness: 0.55,
  starBrightness: 1.15,
  // About 10 / angle^2 (Stiles-Holladay) summed from 1 to 90 degrees. An approximation: the five
  // blur levels pack that light into a few degrees.
  glareShare: 0.09,
  exposure: 1.08,
  fov: 50,
  drsEnabled: true,
  drsMinScale: 0.5,
  drsMaxScale: 1.0,
  detail: 1,
  particleOpacity: 0.85,
  particleSize: 1.0,
};

export const ZERO_AUDIO_MODULATION: AudioModulation = {
  diskTurbulence: 0,
  bloomBoost: 0,
  fieldPulse: 0,
};

export interface GasView {
  /** Column-major view-projection matrix, as three.js keeps it. */
  viewProjection: ArrayLike<number>;
  camera: { x: number; y: number; z: number };
  /** The user's particle size and opacity, 1 at the defaults. */
  size: number;
  brightness: number;
  /** The disk sliders: temperature as a factor, Doppler from 0 to 1. */
  temperature: number;
  doppler: number;
  /** Spheres that hide gas behind them: shadows, stars, planets. */
  occluders: readonly { x: number; y: number; z: number; r: number }[];
  /** The ray-traced disk of a lone hole: normal and outer radius, half height and how strongly it shows. */
  disk?: { slab: { x: number; y: number; z: number; w: number }; sheet: { x: number; y: number } };
}
