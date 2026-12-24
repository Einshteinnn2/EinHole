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
  /** Dual-Kawase HDR Bloom intensity (0.0 .. 1.5) */
  bloomIntensity: number;
  /** HDR Bloom soft-knee luminance threshold (0.5 .. 2.5) */
  bloomThreshold: number;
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
  coronaBoost: number;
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
  bloomIntensity: 0.55,
  bloomThreshold: 1.1,
  exposure: 1.08,
  fov: 50,
  drsEnabled: true,
  drsMinScale: 0.4,
  drsMaxScale: 1.0,
  detail: 1,
  particleOpacity: 0.85,
  particleSize: 1.0,
};

export const ZERO_AUDIO_MODULATION: AudioModulation = {
  coronaBoost: 0,
  diskTurbulence: 0,
  bloomBoost: 0,
  fieldPulse: 0,
};
