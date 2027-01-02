import { DEFAULT_PARTICLE_COUNT, type PhysicsConfig } from '../physics/types.ts';
import type { RenderSettings } from '../render/types.ts';
import { timeScaleOf, type Settings, type SettingsStore } from './settings.ts';

interface Engine {
  config: PhysicsConfig;
  syncBlackHoleRadii: () => void;
  scaleGasMass: (factor: number) => void;
  resizeGas: (count: number) => void;
  initializeState: () => void;
}

interface Renderer {
  settings: RenderSettings;
  setDetail: (detail: number) => void;
  invalidateDiskGas: () => void;
}

const DETAIL_KEYS: readonly (keyof RenderSettings)[] = ['detail', 'drsMinScale', 'drsMaxScale'];

/** The one place that writes settings into the running scene. */
export function bindSettings(store: SettingsStore, engine: Engine, renderer: Renderer, camera: { moveSpeed: number }) {
  /** The density setting at which the gas of this scene has its own mass. */
  let gasUnit = 1;

  const writeRender = ({ render }: Settings, { render: old }: Settings) => {
    const changed = (Object.keys(render) as (keyof RenderSettings)[]).filter((key) => render[key] !== old[key]);
    Object.assign(renderer.settings, Object.fromEntries(changed.map((key) => [key, render[key]])));
    if (changed.some((key) => DETAIL_KEYS.includes(key))) renderer.setDetail(render.detail);
    if (changed.includes('diskDensity')) {
      engine.scaleGasMass(render.diskDensity / old.diskDensity);
      renderer.invalidateDiskGas();
    }
  };

  // One listener, so that the order is fixed: values first, accelerations last.
  store.subscribe((state, old) => {
    if (state.physics !== old.physics) {
      Object.assign(engine.config, state.physics);
      if (state.physics.G !== old.physics.G) engine.syncBlackHoleRadii();
    }
    if (state.render !== old.render) writeRender(state, old);
    if (state.particleCount !== old.particleCount) {
      engine.resizeGas(state.particleCount);
      renderer.invalidateDiskGas();
    }
    if (state.cameraSpeed !== old.cameraSpeed) camera.moveSpeed = state.cameraSpeed;
    if (state.speed !== old.speed) engine.config.timeScale = timeScaleOf(state);
    if (state.revision !== old.revision) {
      engine.syncBlackHoleRadii();
      engine.initializeState();
    }
  });

  const start = store.getState();
  Object.assign(engine.config, start.physics, { timeScale: timeScaleOf(start) });
  Object.assign(renderer.settings, start.render);
  camera.moveSpeed = start.cameraSpeed;

  return {
    /** A scene loader made new gas and may have set physics of its own. */
    sceneLoaded(): void {
      const { sceneId, physics, render } = store.getState();
      Object.assign(engine.config, physics);
      // The cloud takes no density on load.
      gasUnit = sceneId === 'cloud' ? render.diskDensity : 1;
      if (sceneId !== 'cloud') engine.scaleGasMass(render.diskDensity);
    },
    /** Every setting back to its default, on the running scene. */
    reset(): void {
      engine.scaleGasMass(gasUnit);
      gasUnit = 1;
      // Also removes the parcels that thrown holes brought.
      engine.resizeGas(DEFAULT_PARTICLE_COUNT);
      store.getState().reset();
      renderer.invalidateDiskGas();
    },
  };
}
