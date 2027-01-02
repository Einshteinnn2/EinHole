/** The settings sliders and switches: they write the store, and they show what the scene runs with. */
import { mainSequenceTemperature } from '../physics/mainSequence.ts';
import type { PhysicsEngine } from '../physics/engine.ts';
import type { MassiveBody } from '../physics/types.ts';
import type { RelativisticRenderer } from '../render/pipeline.ts';
import type { ScenePresetId } from '../scenes/presets.ts';
import { DEFAULT_VOLUME } from '../audio/tracks.ts';
import { DEFAULT_CAMERA_SPEED, timeScaleOf, type SettingsStore } from '../state/settings.ts';
import { objectShown, setHoleSetting, syncObjectPanel } from './objectPanel.ts';
import type { UserPresetPayload } from './presetPanel.ts';

export interface SettingsControlsDeps {
  q: (selector: string) => HTMLElement;
  engine: PhysicsEngine;
  renderer: RelativisticRenderer;
  settings: SettingsStore;
  cb: {
    onSelectScene: (id: ScenePresetId) => void;
    onParticleCountChange: (count: number) => void;
    onResetSettings: () => void;
  };
  selected: () => MassiveBody | null;
  sceneId: () => ScenePresetId;
  paintRanges: () => void;
  setVolume: (volume: number) => void;
}

export class SettingsControls {
  private readonly deps: SettingsControlsDeps;
  /** Masses before the user moved the slider, for the defaults button. */
  private readonly editedMasses = new Map<MassiveBody, [number, number]>();

  constructor(deps: SettingsControlsDeps) {
    this.deps = deps;
  }

  bind(): void {
    this.deps.q('#btn-defaults').addEventListener('click', () => {
      for (const [body, [mass, colorTemp]] of this.editedMasses) if (body.active) Object.assign(body, { mass, colorTemp });
      this.editedMasses.clear();
      for (const body of this.deps.engine.bodies) {
        delete body.diskTemperature;
        delete body.viscosity;
      }
      this.deps.cb.onResetSettings();
      this.deps.setVolume(DEFAULT_VOLUME);
      (this.deps.q('#ctl-camspeed') as HTMLInputElement).value = String(DEFAULT_CAMERA_SPEED);
      this.deps.q('#val-camspeed').textContent = String(DEFAULT_CAMERA_SPEED);
      this.syncPhysics();
      this.syncMatter();
    });

    const bindRange = (id: string, valId: string, format: (v: number) => string, apply: (v: number) => void) => {
      const inp = this.deps.q(id) as HTMLInputElement;
      const valEl = this.deps.q(valId);
      inp.addEventListener('input', () => {
        const v = parseFloat(inp.value);
        valEl.textContent = format(v);
        apply(v);
      });
    };

    bindRange('#ctl-timescale', '#val-timescale', (v) => `${v}×`, (v) => {
      this.deps.settings.getState().change({ speed: v });
    });
    bindRange('#ctl-mass', '#val-mass', (v) => v.toFixed(4), (v) => {
      const target = objectShown(this.deps.engine, this.deps.selected());
      if (target) {
        if (!this.editedMasses.has(target)) this.editedMasses.set(target, [target.mass, target.colorTemp]);
        target.mass = v;
        if (target.kind === 'star') target.colorTemp = mainSequenceTemperature(v);
        this.deps.engine.syncBlackHoleRadii();
      }
    });
    bindRange('#ctl-detail', '#val-detail', (v) => `${Math.round(v * 100)}%`, (v) => {
      this.deps.settings.getState().change({ render: { detail: v } });
    });
    bindRange('#ctl-density', '#val-density', (v) => `${v.toFixed(2)}×`, (v) => {
      this.deps.settings.getState().change({ render: { diskDensity: v } });
    });
    bindRange('#ctl-visc', '#val-visc', (v) => v.toFixed(2), (v) => {
      if (setHoleSetting(this.deps.engine, this.deps.selected(), 'viscosity', v)) this.deps.settings.getState().change({ physics: { viscosityAlpha: v } });
    });
    bindRange('#ctl-pcount', '#val-pcount', (v) => Math.round(v).toLocaleString('uk-UA'), () => {});
    this.deps.q('#ctl-pcount').addEventListener('change', (e) => {
      this.deps.cb.onParticleCountChange(Math.round(Number((e.target as HTMLInputElement).value)));
    });
    bindRange('#ctl-temp', '#val-temp', (v) => `${Math.round(v * 100)}%`, (v) => {
      if (setHoleSetting(this.deps.engine, this.deps.selected(), 'diskTemperature', v)) this.deps.settings.getState().change({ render: { diskTemperature: v } });
    });
    bindRange('#ctl-doppler', '#val-doppler', (v) => `${Math.round(v * 100)}%`, (v) => {
      this.deps.settings.getState().change({ render: { dopplerStrength: v } });
    });
    bindRange('#ctl-bloom', '#val-bloom', (v) => v.toFixed(2), (v) => {
      this.deps.settings.getState().change({ render: { glareShare: v } });
    });
    bindRange('#ctl-g', '#val-g', (v) => v.toFixed(2), (v) => {
      this.deps.settings.getState().change({ physics: { G: v } });
    });
    bindRange('#ctl-nebula', '#val-nebula', (v) => v.toFixed(2), (v) => {
      this.deps.settings.getState().change({ render: { nebulaBrightness: v } });
    });
    bindRange('#ctl-stars', '#val-stars', (v) => v.toFixed(2), (v) => {
      this.deps.settings.getState().change({ render: { starBrightness: v } });
    });
    bindRange('#ctl-fov', '#val-fov', (v) => `${Math.round(v)}°`, (v) => {
      this.deps.settings.getState().change({ render: { fov: v } });
    });
    bindRange('#ctl-camspeed', '#val-camspeed', (v) => `${Math.round(v)}`, (v) => {
      this.deps.settings.getState().change({ cameraSpeed: v });
    });
    // Recompute accelerations before the next half-kick, including manual
    // stepping from pause. Only do the full solve on committed slider edits.
    this.deps.q('#ctl-mass').addEventListener('change', () => this.deps.engine.initializeState());
    for (const id of ['#ctl-g', '#ctl-density']) {
      this.deps.q(id).addEventListener('change', () => this.deps.settings.getState().commit());
    }
    (this.deps.q('#ctl-pw') as HTMLInputElement).addEventListener('change', (e) => {
      this.deps.settings.getState().change({ physics: { usePaczynskiWiita: (e.target as HTMLInputElement).checked } });
      this.deps.settings.getState().commit();
    });
    (this.deps.q('#ctl-feed') as HTMLInputElement).addEventListener('change', (e) => {
      this.deps.settings.getState().change({ physics: { enableAccretionFeed: (e.target as HTMLInputElement).checked } });
    });
    (this.deps.q('#ctl-tidal') as HTMLInputElement).addEventListener('change', (e) => {
      this.deps.settings.getState().change({ physics: { enableTidalDisruption: (e.target as HTMLInputElement).checked } });
    });
    (this.deps.q('#ctl-gw') as HTMLInputElement).addEventListener('change', (e) => {
      this.deps.settings.getState().change({ physics: { enableGravitationalWaves: (e.target as HTMLInputElement).checked } });
    });
    (this.deps.q('#ctl-drs') as HTMLInputElement).addEventListener('change', (e) => {
      this.deps.settings.getState().change({ render: { drsEnabled: (e.target as HTMLInputElement).checked } });
    });
  }

  syncMatter(): void {
    const hole = this.deps.engine.bodies.find((b) => b.active && b.kind === 'black_hole');
    const scene = { temperature: this.deps.renderer.settings.diskTemperature, viscosity: this.deps.engine.config.viscosityAlpha };
    syncObjectPanel((sel) => this.deps.q(sel), objectShown(this.deps.engine, this.deps.selected()), scene, (id, locked) => this.lock(id, locked));
    for (const id of ['density', 'doppler', 'feed', 'tidal', 'pw', 'gw']) {
      this.lock(id, !hole);
    }
    this.deps.paintRanges();
  }

  /** A setting the scene cannot use stays in its place, off, and says why. */
  private lock(id: string, locked: boolean): void {
    const input = this.deps.q('#ctl-' + id) as HTMLInputElement;
    input.disabled = locked;
    input.closest<HTMLElement>('.control-row, .toggle-row')!.classList.toggle('locked', locked);
  }

  /** Show the values a freshly loaded scene actually runs with. */
  syncPhysics(): void {
    const c = this.deps.engine.config;
    const set = (id: string, value: number, text: string) => {
      (this.deps.q('#ctl-' + id) as HTMLInputElement).value = String(value);
      this.deps.q('#val-' + id).textContent = text;
    };
    const r = this.deps.renderer.settings;
    const percent = (v: number) => `${Math.round(v * 100)}%`;
    set('g', c.G, c.G.toFixed(2));
    set('pcount', this.deps.engine.targetParticleCount, this.deps.engine.targetParticleCount.toLocaleString('uk-UA'));
    set('detail', r.detail, percent(r.detail));
    set('density', r.diskDensity, `${r.diskDensity.toFixed(2)}×`);
    set('doppler', r.dopplerStrength, percent(r.dopplerStrength));
    set('bloom', r.glareShare, r.glareShare.toFixed(2));
    set('nebula', r.nebulaBrightness, r.nebulaBrightness.toFixed(2));
    set('stars', r.starBrightness, r.starBrightness.toFixed(2));
    set('fov', r.fov, `${Math.round(r.fov)}°`);
    (this.deps.q('#ctl-pw') as HTMLInputElement).checked = c.usePaczynskiWiita;
    (this.deps.q('#ctl-tidal') as HTMLInputElement).checked = c.enableTidalDisruption;
    (this.deps.q('#ctl-drs') as HTMLInputElement).checked = r.drsEnabled;
    (this.deps.q('#ctl-feed') as HTMLInputElement).checked = c.enableAccretionFeed;
    (this.deps.q('#ctl-gw') as HTMLInputElement).checked = c.enableGravitationalWaves;
    this.syncMatter();
    this.renderSpeed();
  }

  renderSpeed(): void {
    const speed = timeScaleOf(this.deps.settings.getState());
    (this.deps.q('#ctl-timescale') as HTMLInputElement).value = String(speed);
    this.deps.q('#val-timescale').textContent = `${speed}×`;
    this.deps.paintRanges();
  }

  buildPreset(name: string): UserPresetPayload {
    return {
      name,
      sceneId: this.deps.sceneId(),
      particleCount: this.deps.engine.targetParticleCount,
      physics: {
        G: this.deps.engine.config.G,
        usePaczynskiWiita: this.deps.engine.config.usePaczynskiWiita,
        enableAccretionFeed: this.deps.engine.config.enableAccretionFeed,
        enableTidalDisruption: this.deps.engine.config.enableTidalDisruption,
        enableGravitationalWaves: this.deps.engine.config.enableGravitationalWaves,
        viscosityAlpha: this.deps.engine.config.viscosityAlpha,
        timeScale: timeScaleOf(this.deps.settings.getState()),
      },
      render: { ...this.deps.renderer.settings },
    };
  }

  applyPreset(payload: UserPresetPayload): void {
    const { timeScale, ...physics } = payload.physics;
    // Orbit speeds depend on G and the force law, so they go in before the load.
    this.deps.settings.getState().change({ physics, render: { ...payload.render, horizonScale: 1, diskThickness: 1 }, speed: timeScale });
    this.deps.cb.onSelectScene(payload.sceneId);
    this.deps.cb.onParticleCountChange(payload.particleCount);
    // Loading a scene sets its own regime and speed, so the saved ones go on top.
    this.deps.settings.getState().change({ physics, speed: timeScale });
    this.deps.settings.getState().commit();
    this.syncPhysics();
  }
}
