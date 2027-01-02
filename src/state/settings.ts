import { createStore } from 'zustand/vanilla';
import { subscribeWithSelector } from 'zustand/middleware';
import { DEFAULT_PARTICLE_COUNT, DEFAULT_PHYSICS_CONFIG, type PhysicsConfig } from '../physics/types.ts';
import { DEFAULT_RENDER_SETTINGS, type RenderSettings } from '../render/types.ts';
import { SUPPLIED_SCENES, type ScenePresetId } from '../scenes/presets.ts';

/** Time runs slowly enough to feel the distances. */
export const DEFAULT_TIME_SCALE = 0.35;
export const DEFAULT_CAMERA_SPEED = 18;
/** Orbits of a pair take minutes at the default speed. */
const PAIR_TIME_SCALE = 3;
const PAIR_SCENES: readonly ScenePresetId[] = ['binary', 'merger', 'tidal_collision'];

export type PhysicsSettings = Pick<PhysicsConfig, 'G' | 'usePaczynskiWiita' | 'enableAccretionFeed'
  | 'enableTidalDisruption' | 'enableGravitationalWaves' | 'viscosityAlpha'>;

/** The user's speed, the speed-up of the scene above it, and what a slow device still reaches. */
interface Speed {
  chosen: number;
  scene: number | null;
  cap: number | null;
}

interface SettingsValues {
  sceneId: ScenePresetId;
  physics: PhysicsSettings;
  render: RenderSettings;
  particleCount: number;
  cameraSpeed: number;
  speed: Speed;
  /** Grows when the accelerations of the scene must be computed again. */
  revision: number;
}

interface SettingsPatch {
  physics?: Partial<PhysicsSettings>;
  render?: Partial<RenderSettings>;
  particleCount?: number;
  cameraSpeed?: number;
  /** A speed the user chose. It lifts the scene's speed-up and the cap of lag. */
  speed?: number;
}

export interface Settings extends SettingsValues {
  /** A live change, for a slider that still moves. */
  change: (patch: SettingsPatch) => void;
  /** The change is final. */
  commit: () => void;
  applyScene: (id: ScenePresetId) => void;
  /** Time goes at least this fast; a faster choice of the user stays. */
  speedUp: (to: number) => void;
  /** Lag ends the speed here. Nothing else changes. */
  capSpeed: (end: number) => void;
  /** Every default, on the running scene. */
  reset: () => void;
}

/** The speed of the user or the scene, also while a slow device holds it down. */
export const chosenSpeedOf = ({ speed }: Pick<Settings, 'speed'>): number => speed.scene ?? speed.chosen;
export const timeScaleOf = (state: Pick<Settings, 'speed'>): number => state.speed.cap ?? chosenSpeedOf(state);

/** What a scene decides for itself; everything else is the user's. */
function regime(id: ScenePresetId): Partial<PhysicsSettings> {
  return {
    viscosityAlpha: id === 'gargantua' ? 0.25 : id === 'cloud' ? 0 : 0.08,
    enableAccretionFeed: SUPPLIED_SCENES.includes(id),
    enableGravitationalWaves: true,
  };
}

function defaults(id: ScenePresetId): Omit<SettingsValues, 'revision'> {
  const { G, usePaczynskiWiita, enableAccretionFeed, enableTidalDisruption, enableGravitationalWaves, viscosityAlpha } = DEFAULT_PHYSICS_CONFIG;
  return {
    sceneId: id,
    physics: {
      G, usePaczynskiWiita, enableAccretionFeed, enableTidalDisruption, enableGravitationalWaves, viscosityAlpha,
      ...regime(id),
    },
    render: { ...DEFAULT_RENDER_SETTINGS },
    particleCount: DEFAULT_PARTICLE_COUNT,
    cameraSpeed: DEFAULT_CAMERA_SPEED,
    speed: { chosen: DEFAULT_TIME_SCALE, scene: PAIR_SCENES.includes(id) ? PAIR_TIME_SCALE : null, cap: null },
  };
}

export function createSettings() {
  return createStore<Settings>()(subscribeWithSelector((set) => ({
    ...defaults('gargantua'),
    revision: 0,
    change: ({ physics, render, speed, ...rest }) => set((s) => ({
      ...rest,
      physics: physics ? { ...s.physics, ...physics } : s.physics,
      render: render ? { ...s.render, ...render } : s.render,
      speed: speed === undefined ? s.speed : { chosen: speed, scene: null, cap: null },
    })),
    commit: () => set((s) => ({ revision: s.revision + 1 })),
    applyScene: (id) => set((s) => {
      const same = s.sceneId === id;
      // A reload keeps a speed that the user set over the scene's own.
      const own = same && s.speed.scene === null;
      const speedUp = !own && PAIR_SCENES.includes(id) && s.speed.chosen < PAIR_TIME_SCALE;
      return {
        sceneId: id,
        physics: same ? s.physics : { ...s.physics, ...regime(id) },
        speed: { chosen: s.speed.chosen, scene: speedUp ? PAIR_TIME_SCALE : null, cap: null },
      };
    }),
    speedUp: (to) => set((s) => (
      chosenSpeedOf(s) >= to ? s : { speed: { chosen: s.speed.chosen, scene: to, cap: null } }
    )),
    capSpeed: (end) => set((s) => ({ speed: { ...s.speed, cap: end } })),
    reset: () => set((s) => ({ ...defaults(s.sceneId), revision: s.revision + 1 })),
  })));
}

export type SettingsStore = ReturnType<typeof createSettings>;
