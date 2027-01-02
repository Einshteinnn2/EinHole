import { describe, expect, it } from 'vitest';
import { DEFAULT_PARTICLE_COUNT, DEFAULT_PHYSICS_CONFIG } from '../physics/types.ts';
import { DEFAULT_RENDER_SETTINGS, type RenderSettings } from '../render/types.ts';
import { createSettings, DEFAULT_CAMERA_SPEED, DEFAULT_TIME_SCALE, timeScaleOf, type PhysicsSettings } from './settings.ts';
import { bindSettings } from './bind.ts';

const speed = (store: ReturnType<typeof createSettings>) => timeScaleOf(store.getState());

describe('settings store', () => {
  const physics: PhysicsSettings = {
    G: 2, usePaczynskiWiita: false, enableAccretionFeed: false, enableTidalDisruption: false,
    enableGravitationalWaves: false, viscosityAlpha: 0.9,
  };

  it.each(Object.entries(physics))('physics.%s changes alone and resets', (key, value) => {
    const store = createSettings();
    const before = store.getState().physics;
    store.getState().change({ physics: { [key]: value } });
    expect(store.getState().physics).toEqual({ ...before, [key]: value });
    store.getState().reset();
    expect(store.getState().physics).toEqual(before);
  });

  it.each(Object.keys(DEFAULT_RENDER_SETTINGS))('render.%s changes alone and resets', (key) => {
    const store = createSettings();
    const old = DEFAULT_RENDER_SETTINGS[key as keyof RenderSettings];
    const value = typeof old === 'boolean' ? !old : old / 2;
    store.getState().change({ render: { [key]: value } });
    expect(store.getState().render).toEqual({ ...DEFAULT_RENDER_SETTINGS, [key]: value });
    store.getState().reset();
    expect(store.getState().render).toEqual(DEFAULT_RENDER_SETTINGS);
  });

  it.each([['particleCount', 2000, DEFAULT_PARTICLE_COUNT], ['cameraSpeed', 40, DEFAULT_CAMERA_SPEED]] as const)(
    '%s changes and resets', (key, value, fallback) => {
      const store = createSettings();
      store.getState().change({ [key]: value });
      expect(store.getState()[key]).toBe(value);
      store.getState().reset();
      expect(store.getState()[key]).toBe(fallback);
    });

  it('a new scene sets viscosity, feed, waves and speed, and nothing else', () => {
    const store = createSettings();
    store.getState().change({ physics: { G: 2, enableTidalDisruption: false }, render: { fov: 60 }, particleCount: 3000 });
    store.getState().applyScene('binary');
    const s = store.getState();
    expect(s.physics).toEqual({
      ...s.physics, G: 2, enableTidalDisruption: false,
      viscosityAlpha: 0.08, enableAccretionFeed: true, enableGravitationalWaves: true,
    });
    expect([s.render.fov, s.particleCount, speed(store)]).toEqual([60, 3000, 3]);
    store.getState().applyScene('cloud');
    expect([store.getState().physics.viscosityAlpha, speed(store)]).toEqual([0, DEFAULT_TIME_SCALE]);
  });

  it('a reload of the same scene keeps the values of the user', () => {
    const store = createSettings();
    store.getState().applyScene('binary');
    store.getState().change({ physics: { viscosityAlpha: 1, enableAccretionFeed: false, enableGravitationalWaves: false }, speed: 1 });
    const chosen = store.getState().physics;
    store.getState().applyScene('binary');
    expect(store.getState().physics).toEqual(chosen);
    expect(speed(store)).toBe(1);
  });

  it('lag only caps the speed; the slider and a scene lift the cap', () => {
    const store = createSettings();
    store.getState().change({ speed: 5 });
    store.getState().capSpeed(2);
    expect([store.getState().speed.chosen, speed(store)]).toEqual([5, 2]);
    store.getState().applyScene('cloud');
    expect(speed(store)).toBe(5);
    store.getState().capSpeed(2);
    store.getState().change({ speed: 4 });
    expect(speed(store)).toBe(4);
  });

  it('a speed-up never slows the user down and belongs to its scene', () => {
    const store = createSettings();
    store.getState().speedUp(3);
    expect(speed(store)).toBe(3);
    store.getState().applyScene('cloud');
    expect(speed(store)).toBe(DEFAULT_TIME_SCALE);
    store.getState().change({ speed: 6 });
    store.getState().speedUp(3);
    expect(speed(store)).toBe(6);
  });

  it('commit and reset ask for the scene to be computed again; a live change does not', () => {
    const store = createSettings();
    store.getState().change({ physics: { G: 2 } });
    expect(store.getState().revision).toBe(0);
    store.getState().commit();
    store.getState().reset();
    expect(store.getState().revision).toBe(2);
  });

  it('subscribers hear only their own slice', () => {
    const store = createSettings();
    const heard: number[] = [];
    store.subscribe((s) => s.physics.G, (G) => heard.push(G));
    store.getState().change({ render: { fov: 60 } });
    store.getState().change({ physics: { G: 2 } });
    expect(heard).toEqual([2]);
  });

  it('starts as the app starts', () => {
    const s = createSettings().getState();
    expect(s.physics.G).toBe(DEFAULT_PHYSICS_CONFIG.G);
    expect([s.physics.viscosityAlpha, s.physics.enableAccretionFeed, s.physics.enableGravitationalWaves]).toEqual([0.25, true, true]);
    expect(timeScaleOf(s)).toBe(DEFAULT_TIME_SCALE);
  });
});

/** A scene that records what the store makes of it. */
function scene() {
  const log: string[] = [];
  let mass = 1;
  const engine = {
    config: { ...DEFAULT_PHYSICS_CONFIG },
    syncBlackHoleRadii: () => { log.push('radii'); },
    scaleGasMass: (f: number) => { mass *= f; },
    resizeGas: (n: number) => { log.push(`resize ${n}`); },
    initializeState: () => { log.push('init'); },
  };
  const renderer = {
    settings: { ...DEFAULT_RENDER_SETTINGS },
    setDetail(v: number) { Object.assign(this.settings, { detail: v, drsMaxScale: v, drsMinScale: Math.min(0.5, v) }); },
    invalidateDiskGas: () => { log.push('gas'); },
  };
  const camera = { moveSpeed: 0 };
  const store = createSettings();
  const bound = bindSettings(store, engine, renderer, camera);
  return { store, s: () => store.getState(), engine, renderer, camera, bound, log, mass: () => mass };
}

describe('only the store writes the running scene', () => {
  it('runs at the speed of the store, through lag, a new scene and a reset', () => {
    const { s, engine, bound } = scene();
    expect(engine.config.timeScale).toBe(DEFAULT_TIME_SCALE);
    s().change({ speed: 5 });
    expect(engine.config.timeScale).toBe(5);
    s().capSpeed(2);
    expect(engine.config.timeScale).toBe(2);
    s().applyScene('cloud');
    expect(engine.config.timeScale).toBe(5);
    // A writer from outside does not survive a reset.
    engine.config.timeScale = 1;
    bound.reset();
    expect(engine.config.timeScale).toBe(DEFAULT_TIME_SCALE);
  });

  it('writes a setting and takes it back', () => {
    const { s, engine, renderer, camera, log } = scene();
    expect(engine.config.viscosityAlpha).toBe(0.25);
    expect(camera.moveSpeed).toBe(DEFAULT_CAMERA_SPEED);
    s().change({ physics: { G: 2, usePaczynskiWiita: false }, render: { fov: 70 }, cameraSpeed: 5, particleCount: 4000 });
    expect([engine.config.G, engine.config.usePaczynskiWiita, renderer.settings.fov, camera.moveSpeed]).toEqual([2, false, 70, 5]);
    expect(log).toEqual(['radii', 'resize 4000', 'gas']);
    s().change({ physics: { G: 1 }, render: { fov: 55 } });
    expect([engine.config.G, renderer.settings.fov]).toEqual([1, 55]);
  });

  it('sets the render scale together with the detail', () => {
    const { s, renderer } = scene();
    s().change({ render: { detail: 0.4 } });
    expect([renderer.settings.drsMaxScale, renderer.settings.drsMinScale]).toEqual([0.4, 0.4]);
    // An imported set may carry bounds of its own: the detail decides.
    s().change({ render: { drsMaxScale: 2 } });
    expect(renderer.settings.drsMaxScale).toBe(0.4);
  });

  it('recomputes the accelerations when a change is final', () => {
    const { s, log } = scene();
    s().commit();
    expect(log).toEqual(['radii', 'init']);
  });

  it('keeps the gas mass in step with the density, also after a new scene and a reset', () => {
    const { s, bound, mass } = scene();
    s().change({ render: { diskDensity: 2 } });
    expect(mass()).toBe(2);
    // The cloud takes no density on load: its gas stands for the setting it was made at.
    s().applyScene('cloud');
    bound.sceneLoaded();
    expect(mass()).toBe(2);
    s().change({ render: { diskDensity: 4 } });
    expect(mass()).toBe(4);
    bound.reset();
    expect(mass()).toBe(2);
  });

  it('gives the gas of a loaded scene the chosen density, and its own physics back', () => {
    const { s, engine, bound, mass } = scene();
    s().change({ render: { diskDensity: 0.5 }, physics: { enableGravitationalWaves: false } });
    s().applyScene('gargantua');
    engine.config.enableGravitationalWaves = true; // the scene loader does this
    bound.sceneLoaded();
    expect(engine.config.enableGravitationalWaves).toBe(false);
    // 0.5 for the slider on the old gas, 0.5 for the new gas.
    expect(mass()).toBe(0.25);
  });
});
