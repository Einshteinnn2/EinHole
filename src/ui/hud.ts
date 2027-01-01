import type { PhysicsEngine } from '../physics/engine.ts';
import { mainSequenceTemperature } from '../physics/mainSequence.ts';
import { TimeRate } from './time-rate';
import { SCENE_RADIUS, type BodyKind, type ImpulseMode, type MassiveBody } from '../physics/types.ts';
import type { RelativisticRenderer } from '../render/pipeline.ts';
import type { ScenePresetId } from '../scenes/presets.ts';
import { CameraController, type CameraMode } from '../controls/cameraController.ts';
import { InteractionController, type InteractionTool } from '../controls/interactionController.ts';
import type { MusicPlayer } from '../audio/music.ts';
import { DEFAULT_VOLUME } from '../audio/tracks.ts';
import { BODIES, hudMarkup, ICONS, type Sheet } from './hudMarkup.ts';

const DEFAULT_CAMERA_SPEED = 18;
const STORAGE_KEY = 'einhole_user_presets_v1';

export interface UserPresetPayload {
  name: string;
  sceneId: ScenePresetId;
  particleCount: number;
  physics: {
    G: number;
    usePaczynskiWiita: boolean;
    enableAccretionFeed: boolean;
    enableTidalDisruption: boolean;
    timeScale: number;
    enableGravitationalWaves?: boolean;
    viscosityAlpha?: number;
  };
  render: RelativisticRenderer['settings'];
}

export interface HudCallbacks {
  onSelectScene: (id: ScenePresetId) => void;
  onResetScene: () => void;
  onTogglePause: () => boolean;
  onParticleCountChange: (count: number) => void;
  onFocusBarycenter: () => void;
  onFocusBlackHole: () => void;
  onResetSettings: () => void;
  onSoundChosen: () => void;
}

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
/** A touch has no hover: the volume leaves by itself after this time. */
const TOUCH_VOLUME_MS = 4000;

export class HudController {
  private readonly root: HTMLElement;
  private readonly engine: PhysicsEngine;
  private readonly renderer: RelativisticRenderer;
  private readonly cameraCtrl: CameraController;
  private readonly interactCtrl: InteractionController;
  private readonly music: MusicPlayer;
  private readonly cb: HudCallbacks;

  private activeSceneId: ScenePresetId = 'gargantua';
  private selectedBody: MassiveBody | null = null;
  private hudHidden = false;
  private openSheet: Sheet | null = null;
  private sheetTrigger: HTMLButtonElement | null = null;
  private revealTimer = 0;
  /** Unrounded, so that small trackpad steps add up. */
  private volume = DEFAULT_VOLUME;
  private soundTimer = 0;
  /** Masses before the user moved the slider, for the defaults button. */
  private readonly editedMasses = new Map<MassiveBody, [number, number]>();
  private readonly soundEvents = new AbortController();

  // Cached telemetry DOM nodes for zero-layout-thrash updates
  private elFps!: HTMLElement;
  private elDrs!: HTMLElement;
  private elParticles!: HTMLElement;
  private elDrift!: HTMLElement;
  private elModel!: HTMLElement;
  private elDistance!: HTMLElement;
  private elMass!: HTMLElement;
  private elPauseBtn!: HTMLButtonElement;
  private elInspector!: HTMLElement;
  private elInspectorBody!: HTMLElement;
  private elSound!: HTMLElement;
  private elGlow!: HTMLElement;
  private glowFrame = 0;
  private glowLevel = 0;
  private seeking = false;
  private paused = false;
  private readonly timeRate = new TimeRate();
  private elPresetSelect!: HTMLSelectElement;
  /** The speed the user chose, while a slow device holds the scene below it. */
  private cappedFrom: number | null = null;
  /** Counts the user's scene and setting choices: a file read that one of them overtakes is dropped. */
  private choices = 0;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(
    root: HTMLElement,
    engine: PhysicsEngine,
    renderer: RelativisticRenderer,
    cameraCtrl: CameraController,
    interactCtrl: InteractionController,
    music: MusicPlayer,
    cb: HudCallbacks
  ) {
    this.root = root;
    this.engine = engine;
    this.renderer = renderer;
    this.cameraCtrl = cameraCtrl;
    this.interactCtrl = interactCtrl;
    this.music = music;
    this.cb = cb;

    this.buildDom();
    this.bindEvents();
    this.setPaused(false);
    this.syncSound();
    this.paintRanges();

    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        if (this.elSound.classList.contains('open')) {
          if (this.elSound.contains(document.activeElement)) this.q('#btn-music').focus();
          this.setSoundOpen(false);
        }
        else if (this.openSheet) this.toggleSheet(this.openSheet, true);
        else if (this.interactCtrl.tool !== 'inspect') this.setTool('inspect');
        else if (this.selectedBody) this.setSelectedBody(null);
        return;
      }
      if (e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD') {
        const flight = this.q('[data-cam="free"]') as HTMLButtonElement;
        if (flight.disabled) {
          flight.disabled = false;
          flight.title = '';
          this.q('#flight-hint').textContent = 'WASD · Q/E · Shift';
        }
      }
      if ((e.code === 'Space' && e.target instanceof HTMLElement && e.target.closest('button, a, summary')) || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
        return;
      }
      if (e.code === 'KeyH') {
        this.toggleHud();
      } else if (e.code === 'Space') {
        e.preventDefault();
        this.setPaused(this.cb.onTogglePause());
      }
    };
    window.addEventListener('keydown', this.onKeyDownBound);
  }

  private buildDom(): void {
    this.root.innerHTML = hudMarkup(this.renderer.settings, this.engine.config, this.cameraCtrl.moveSpeed);

    this.elFps = this.q('#tel-fps');
    this.elDrs = this.q('#tel-drs');
    this.elParticles = this.q('#tel-particles');
    this.elDrift = this.q('#tel-drift');
    this.elModel = this.q('#tel-model');
    this.elDistance = this.q('#tel-distance');
    this.elMass = this.q('#tel-mass');
    this.elPauseBtn = this.q('#btn-pause') as HTMLButtonElement;
    this.elInspector = this.q('#body-inspector');
    this.elInspectorBody = this.q('#insp-content');
    this.elSound = this.q('.sound');
    this.elGlow = this.q('#sound-glow');
    this.elPresetSelect = this.q('#preset-select') as HTMLSelectElement;

    this.refreshPresetList();
  }

  private q(sel: string): HTMLElement {
    const el = this.root.querySelector(sel);
    if (!el) throw new Error(`Missing HUD element: ${sel}`);
    return el as HTMLElement;
  }

  private bindEvents(): void {
    this.q('#btn-hide-hud').addEventListener('click', () => this.toggleHud());
    this.q('#btn-reveal-hud').addEventListener('click', () => this.toggleHud());
    this.root.querySelectorAll<HTMLButtonElement>('[data-open]').forEach((button) => {
      button.setAttribute('aria-expanded', 'false');
      button.addEventListener('click', () => {
        const sheet = button.dataset.open as Sheet;
        this.toggleSheet(sheet, this.openSheet === sheet, button);
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-close-sheet]').forEach((button) => {
      button.addEventListener('click', () => {
        if (this.openSheet) this.toggleSheet(this.openSheet, true);
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-panel-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        const own = button.dataset.panelMode === 'basic' ? 'data-basic' : 'data-advanced-only';
        this.setActiveChoice('[data-panel-mode]', (option) => option === button);
        this.root.querySelectorAll<HTMLElement>('[data-basic], [data-advanced-only]').forEach((group) => {
          // Every tab shows only its own settings.
          group.hidden = !group.hasAttribute(own);
        });
        this.q('.panel-body').scrollTop = 0;
      });
    });
    this.root.querySelectorAll<HTMLInputElement>('.control-row input[type="range"]').forEach((input) => {
      const label = input.closest('.control-row')?.querySelector('.control-row-head span');
      if (label?.textContent) input.setAttribute('aria-label', label.textContent);
    });

    this.root.addEventListener('input', () => this.paintRanges());
    const choose = (event: Event, selector: string) => {
      if ((event.target as Element).closest(selector)) this.choices++;
    };
    this.root.addEventListener('click', (e) => choose(e, '[data-scene], #btn-reset, #btn-defaults, #btn-preset-load'), { capture: true });
    this.root.addEventListener('input', (e) => choose(e, '.control-row input:not(#ctl-volume, #ctl-seek, #ctl-mass, #ctl-camspeed), .toggle-row input, #ctl-timescale'), { capture: true });

    // Time controls
    this.elPauseBtn.addEventListener('click', () => this.setPaused(this.cb.onTogglePause()));
    this.q('#btn-reset').addEventListener('click', () => {
      this.cb.onResetScene();
      this.toggleSheet('scenes', true);
    });
    this.q('#btn-focus-hole').addEventListener('click', () => {
      this.setTool('inspect');
      this.setSelectedBody(null);
      this.setActiveChoice('[data-cam]', (option) => option.dataset.cam === 'orbit');
      this.cb.onFocusBlackHole();
      this.toggleSheet('camera', true);
    });
    this.q('#btn-defaults').addEventListener('click', () => {
      for (const [body, [mass, colorTemp]] of this.editedMasses) if (body.active) Object.assign(body, { mass, colorTemp });
      this.editedMasses.clear();
      this.cb.onResetSettings();
      this.setVolume(DEFAULT_VOLUME);
      this.cameraCtrl.moveSpeed = DEFAULT_CAMERA_SPEED;
      (this.q('#ctl-camspeed') as HTMLInputElement).value = String(DEFAULT_CAMERA_SPEED);
      this.q('#val-camspeed').textContent = String(DEFAULT_CAMERA_SPEED);
      this.syncPhysicsControls();
      this.syncMatterControls();
    });

    const bindRange = (id: string, valId: string, format: (v: number) => string, apply: (v: number) => void) => {
      const inp = this.q(id) as HTMLInputElement;
      const valEl = this.q(valId);
      inp.addEventListener('input', () => {
        const v = parseFloat(inp.value);
        valEl.textContent = format(v);
        apply(v);
      });
    };

    bindRange('#ctl-timescale', '#val-timescale', (v) => `${v}×`, (v) => {
      this.engine.config.timeScale = v;
      this.cappedFrom = null;
      this.timeRate.pick(v);
    });
    bindRange('#ctl-mass', '#val-mass', (v) => v.toFixed(4), (v) => {
      const target = this.selectedBody?.active ? this.selectedBody
        : this.engine.bodies.find((b) => b.active && b.kind === 'black_hole');
      if (target) {
        if (!this.editedMasses.has(target)) this.editedMasses.set(target, [target.mass, target.colorTemp]);
        target.mass = v;
        if (target.kind === 'star') target.colorTemp = mainSequenceTemperature(v);
        this.engine.syncBlackHoleRadii();
      }
    });
    bindRange('#ctl-detail', '#val-detail', (v) => `${Math.round(v * 100)}%`, (v) => {
      this.renderer.setDetail(v);
      this.speedScale(10);
    });
    bindRange('#ctl-density', '#val-density', (v) => `${v.toFixed(2)}×`, (v) => {
      this.engine.scaleGasMass(v / this.renderer.settings.diskDensity);
      this.renderer.settings.diskDensity = v;
      this.renderer.invalidateDiskGas();
    });
    bindRange('#ctl-visc', '#val-visc', (v) => v.toFixed(2), (v) => {
      this.engine.config.viscosityAlpha = v;
    });
    bindRange('#ctl-pcount', '#val-pcount', (v) => Math.round(v).toLocaleString('uk-UA'), () => {});
    this.q('#ctl-pcount').addEventListener('change', (e) => {
      // A lighter or heavier scene holds another speed.
      this.speedScale(10);
      this.cb.onParticleCountChange(Math.round(Number((e.target as HTMLInputElement).value)));
    });
    bindRange('#ctl-temp', '#val-temp', (v) => `${Math.round(v * 100)}%`, (v) => {
      this.renderer.settings.diskTemperature = v;
    });
    bindRange('#ctl-doppler', '#val-doppler', (v) => `${Math.round(v * 100)}%`, (v) => {
      this.renderer.settings.dopplerStrength = v;
    });
    bindRange('#ctl-bloom', '#val-bloom', (v) => v.toFixed(2), (v) => {
      this.renderer.settings.glareShare = v;
    });
    bindRange('#ctl-g', '#val-g', (v) => v.toFixed(2), (v) => {
      this.engine.config.G = v;
      this.engine.syncBlackHoleRadii();
    });
    bindRange('#ctl-nebula', '#val-nebula', (v) => v.toFixed(2), (v) => {
      this.renderer.settings.nebulaBrightness = v;
    });
    bindRange('#ctl-stars', '#val-stars', (v) => v.toFixed(2), (v) => {
      this.renderer.settings.starBrightness = v;
    });
    bindRange('#ctl-fov', '#val-fov', (v) => `${Math.round(v)}°`, (v) => {
      this.renderer.settings.fov = v;
    });
    bindRange('#ctl-camspeed', '#val-camspeed', (v) => `${Math.round(v)}`, (v) => {
      this.cameraCtrl.moveSpeed = v;
    });
    // Recompute accelerations before the next half-kick, including manual
    // stepping from pause. Only do the full solve on committed slider edits.
    for (const id of ['#ctl-mass', '#ctl-g', '#ctl-density']) {
      this.q(id).addEventListener('change', () => this.engine.initializeState());
    }
    (this.q('#ctl-pw') as HTMLInputElement).addEventListener('change', (e) => {
      this.engine.config.usePaczynskiWiita = (e.target as HTMLInputElement).checked;
      this.engine.initializeState();
    });
    (this.q('#ctl-feed') as HTMLInputElement).addEventListener('change', (e) => {
      this.engine.config.enableAccretionFeed = (e.target as HTMLInputElement).checked;
    });
    (this.q('#ctl-tidal') as HTMLInputElement).addEventListener('change', (e) => {
      this.engine.config.enableTidalDisruption = (e.target as HTMLInputElement).checked;
    });
    (this.q('#ctl-gw') as HTMLInputElement).addEventListener('change', (e) => {
      this.engine.config.enableGravitationalWaves = (e.target as HTMLInputElement).checked;
    });
    (this.q('#ctl-drs') as HTMLInputElement).addEventListener('change', (e) => {
      this.renderer.settings.drsEnabled = (e.target as HTMLInputElement).checked;
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-scene]').forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.scene as ScenePresetId;
        this.setTool('inspect');
        this.setActiveScene(id);
        this.cb.onSelectScene(id);
        this.toggleSheet('scenes', true);
      });
    });

    if (matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches) {
      const flight = this.q('[data-cam="free"]') as HTMLButtonElement;
      flight.disabled = true;
      flight.title = 'Потрібна клавіатура';
      this.q('#flight-hint').textContent = 'Потрібна клавіатура';
    }
    this.root.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((button) => {
      button.addEventListener('click', () => {
        this.setTool('inspect');
        this.cameraCtrl.setMode(button.dataset.cam as CameraMode);
        this.setActiveChoice('[data-cam]', (option) => option === button);
        this.toggleSheet('camera', true);
      });
    });
    const centerCamera = () => {
      this.setSelectedBody(null);
      this.cb.onFocusBarycenter();
    };
    this.q('#btn-cam-bary').addEventListener('click', () => {
      this.setTool('inspect');
      centerCamera();
      this.toggleSheet('camera', true);
    });
    this.q('#btn-insp-close').addEventListener('click', () => this.setSelectedBody(null));

    this.root.querySelectorAll<HTMLButtonElement>('[data-create]').forEach((button) => {
      button.addEventListener('click', () => {
        const kind = button.dataset.create as BodyKind;
        this.interactCtrl.spawnConfig.kind = kind;
        this.interactCtrl.spawnConfig.mass = BODIES[kind].mass;
        this.setTool('spawn');
        this.toggleSheet('create', true);
      });
    });
    const subSelect = this.q('#ctl-tool-sub') as HTMLSelectElement;
    subSelect.value = this.interactCtrl.impulseConfig.mode;
    this.q('[data-tool="impulse"]').addEventListener('click', () => {
      this.interactCtrl.impulseConfig.mode = subSelect.value as ImpulseMode;
      this.setTool('impulse');
      this.toggleSheet('create', true);
    });
    this.q('#btn-cancel-placement').addEventListener('click', () => this.setTool('inspect'));

    this.bindSound();
    this.bindScrollCue();

    // Presets (localStorage + JSON export/import)
    this.q('#btn-preset-save').addEventListener('click', () => this.saveCurrentPreset());
    this.q('#btn-preset-load').addEventListener('click', () => this.loadSelectedPreset());
    this.elPresetSelect.addEventListener('change', () => this.syncPresetControls());
    this.q('#btn-preset-export').addEventListener('click', () => this.exportJson());
    (this.q('#ctl-preset-import') as HTMLInputElement).addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) void this.importJson(file);
      // The same file can be chosen again.
      (e.target as HTMLInputElement).value = '';
    });
  }

  /** Background music: the default track, without touching the picture. */
  async startMusic(): Promise<boolean> {
    if (!this.music.on) await this.playMusic();
    return this.music.isPlaying();
  }

  private async playMusic(): Promise<void> {
    const status = this.q('#audio-status');
    status.hidden = true;
    try {
      await this.music.start();
    } catch {
      status.textContent = 'Не вдалося ввімкнути звук';
      status.hidden = false;
      // The message lives in the track panel: open it, or nobody sees it.
      if (this.openSheet !== 'tracks') this.toggleSheet('tracks', false);
    }
    this.syncSound();
  }

  /** Marks an open panel that has more below: a scrollbar cannot be counted on, phones hide it. */
  private bindScrollCue(): void {
    const { signal } = this.soundEvents;
    // Capture: a panel's scroll and a summary's toggle do not bubble.
    for (const type of ['scroll', 'click', 'toggle']) this.root.addEventListener(type, () => this.markClipped(), { capture: true, signal });
    window.addEventListener('resize', () => this.markClipped(), { signal });
  }

  private markClipped(): void {
    requestAnimationFrame(() => {
      this.root.querySelectorAll<HTMLElement>('.hud-sheet:not([hidden])').forEach((sheet) => {
        const body = sheet.querySelector<HTMLElement>('.sheet-body, .panel-body, .telemetry-grid');
        if (body) sheet.classList.toggle('more', body.scrollHeight - body.clientHeight - body.scrollTop > 2);
      });
    });
  }

  private bindSound(): void {
    const { signal } = this.soundEvents;
    const toggle = this.q('#btn-music');
    const slider = this.q('#ctl-volume') as HTMLInputElement;

    toggle.addEventListener('click', (e) => {
      this.cb.onSoundChosen();
      if (this.music.on) this.music.stop();
      else void this.playMusic();
      this.setSoundOpen(true);
      // Enter or Space keep the focus, so the volume stays; a finger lets it go by itself.
      if ((e as PointerEvent).pointerType === 'touch') this.closeSoundSoon(TOUCH_VOLUME_MS);
    });
    this.music.onStateChange = () => this.syncSound();
    slider.addEventListener('input', () => this.setVolume(Number(slider.value)));
    // A mouse drag must not keep the focus, or the volume would stay open after it.
    slider.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'touch') this.closeSoundSoon(TOUCH_VOLUME_MS);
      if (e.pointerType !== 'mouse') return;
      slider.blur();
      if (!this.elSound.matches(':hover')) this.setSoundOpen(false);
    });
    slider.addEventListener('pointerdown', () => window.clearTimeout(this.soundTimer));

    // Wheel and trackpad change the volume and never reach the page or the scene.
    this.elSound.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? -e.deltaX : e.deltaY;
      this.setVolume(this.volume - delta * (e.deltaMode === 1 ? 16 : 1) / 1000);
      this.setSoundOpen(true);
    }, { passive: false, signal });

    // A mouse opens the volume by pointing, the keyboard by focus, a finger by the tap.
    this.elSound.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') this.setSoundOpen(true);
    }, { signal });
    this.elSound.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') this.closeSoundSoon(500);
    }, { signal });
    this.elSound.addEventListener('focusin', (e) => {
      if ((e.target as Element).matches(':focus-visible')) this.setSoundOpen(true);
    }, { signal });
    this.elSound.addEventListener('focusout', (e) => {
      // No new target means a blur after a drag or a click, not a keyboard leaving.
      if (e.relatedTarget && !this.elSound.contains(e.relatedTarget as Node)) this.closeSoundSoon(500);
    }, { signal });
    window.addEventListener('pointerdown', (e) => {
      if (!this.elSound.contains(e.target as Node)) this.setSoundOpen(false);
    }, { capture: true, signal });

    this.bindTracks();
  }

  private bindTracks(): void {
    const seek = this.q('#ctl-seek') as HTMLInputElement;
    const rows = this.root.querySelectorAll<HTMLButtonElement>('[data-track]');
    const mark = () => rows.forEach((row) => {
      const current = Number(row.dataset.track) === this.music.track;
      row.classList.toggle('active', current);
      row.setAttribute('aria-pressed', String(current));
    });
    rows.forEach((row) => row.addEventListener('click', () => {
      this.cb.onSoundChosen();
      if (Number(row.dataset.track) !== this.music.track) this.music.loadTrack(Number(row.dataset.track));
      void this.playMusic();
    }));
    this.music.onTrackChange = mark;
    this.music.onTimeChange = () => this.syncSeek();
    mark();

    // While a finger or a mouse holds the bar, playback must not pull the thumb away.
    seek.addEventListener('pointerdown', () => { this.seeking = true; });
    const release = () => { this.seeking = false; this.syncSeek(); };
    seek.addEventListener('pointerup', release);
    seek.addEventListener('pointercancel', release);
    seek.addEventListener('input', () => {
      this.music.seek(Number(seek.value));
      this.q('#seek-now').textContent = clock(Number(seek.value));
    });
  }

  private syncSeek(): void {
    const seek = this.q('#ctl-seek') as HTMLInputElement;
    const total = this.music.duration;
    seek.disabled = !total;
    seek.max = String(total || 1);
    if (!this.seeking) seek.value = String(this.music.position);
    this.q('#seek-now').textContent = clock(Number(seek.value) && total ? Number(seek.value) : 0);
    this.q('#seek-total').textContent = clock(total);
    this.paintRanges();
  }

  private setSoundOpen(open: boolean): void {
    window.clearTimeout(this.soundTimer);
    this.elSound.classList.toggle('open', open);
  }

  private closeSoundSoon(delay: number): void {
    window.clearTimeout(this.soundTimer);
    // Not while the keyboard is on the control.
    this.soundTimer = window.setTimeout(() => {
      if (!this.elSound.querySelector(':focus-visible')) this.setSoundOpen(false);
    }, delay);
  }

  /** A light behind the audio block: it says where the music comes from and follows its loudness. */
  private glow(playing: boolean): void {
    this.elGlow.classList.toggle('on', playing);
    if (!playing || this.glowFrame || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let last = 0;
    const step = (now: number) => {
      // Runs on while the light fades out, then stops.
      if (!this.music.isPlaying() && this.glowLevel < 0.01) { this.glowFrame = 0; return; }
      this.glowFrame = requestAnimationFrame(step);
      if (now - last < 33) return;
      last = now;
      const target = Math.min(1, this.music.level() * 4.5);
      // A quick rise and a slow fall: a pulse, not a flicker.
      this.glowLevel += (target - this.glowLevel) * (target > this.glowLevel ? 0.3 : 0.08);
      this.elGlow.style.setProperty('--level', this.glowLevel.toFixed(3));
    };
    this.glowFrame = requestAnimationFrame(step);
  }

  private setVolume(value: number): void {
    this.volume = Math.max(0, Math.min(1, value));
    this.music.setVolume(this.volume);
    (this.q('#ctl-volume') as HTMLInputElement).value = String(this.volume);
    this.q('#val-volume').textContent = `${Math.round(this.volume * 100)}%`;
    this.paintRanges();
  }

  private syncSound(): void {
    const playing = this.music.on;
    this.glow(this.music.on);
    const button = this.q('#btn-music');
    const label = playing ? 'Вимкнути музику' : 'Увімкнути музику';
    if (button.getAttribute('aria-label') === label) return;
    button.innerHTML = playing ? ICONS.soundOn : ICONS.soundOff;
    button.setAttribute('aria-label', label);
    button.title = label;
    button.setAttribute('aria-pressed', String(playing));
  }

  /** The filled part of every slider track follows its value. */
  private paintRanges(): void {
    this.root.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach((input) => {
      const min = Number(input.min);
      const share = (Number(input.value) - min) / (Number(input.max) - min);
      input.style.setProperty('--fill', `${Math.round(share * 1000) / 10}%`);
    });
  }

  private setActiveChoice(selector: string, isActive: (button: HTMLButtonElement) => boolean): void {
    this.root.querySelectorAll<HTMLButtonElement>(selector).forEach((button) => {
      const active = isActive(button);
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  private setActiveScene(id: ScenePresetId): void {
    this.activeSceneId = id;
    this.setActiveChoice('[data-scene]', (button) => button.dataset.scene === id);
  }

  private toggleSheet(sheet: Sheet, close: boolean, trigger?: HTMLButtonElement): void {
    const previous = this.sheetTrigger;
    if (!close) this.setSoundOpen(false);
    this.openSheet = close ? null : sheet;
    // A sheet opened from another sheet gives focus back to the outer button.
    this.sheetTrigger = close ? null : trigger?.closest('[data-sheet]') ? previous : trigger ?? null;
    this.root.classList.toggle('sheet-open', !close);
    this.root.querySelectorAll<HTMLElement>('[data-sheet]').forEach((panel) => {
      panel.hidden = panel.dataset.sheet !== this.openSheet;
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-open]').forEach((button) => {
      button.setAttribute('aria-expanded', String(button.dataset.open === this.openSheet));
    });
    if (close) previous?.focus();
    else this.q(`[data-sheet="${sheet}"] [data-close-sheet]`).focus();
  }

  private setTool(tool: InteractionTool): void {
    this.interactCtrl.setTool(tool);
    const isSpawn = tool === 'spawn';
    const isPointerTool = tool !== 'inspect';
    this.q('#placement-banner').hidden = !isPointerTool;
    this.root.classList.toggle('placement-active', isPointerTool);
    if (isPointerTool) {
      this.q('#placement-name').textContent = isSpawn ? BODIES[this.interactCtrl.spawnConfig.kind].label : 'Імпульс для газу';
      this.q('#placement-hint').textContent = isSpawn
        ? 'Торкніться сцени або потягніть, щоб задати швидкість.'
        : 'Торкніться сцени або проведіть по газу.';
    }
  }

  pulseReveal(): void {
    if (!this.hudHidden) return;
    window.clearTimeout(this.revealTimer);
    const button = this.q('#btn-reveal-hud');
    button.classList.add('reveal-pulse');
    this.revealTimer = window.setTimeout(() => button.classList.remove('reveal-pulse'), 1000);
  }

  toggleHud(): void {
    if (this.openSheet) this.toggleSheet(this.openSheet, true);
    if (this.interactCtrl.tool !== 'inspect') this.setTool('inspect');
    this.setSoundOpen(false);
    this.hudHidden = !this.hudHidden;
    this.root.classList.toggle('hud-hidden', this.hudHidden);
    this.q(this.hudHidden ? '#btn-reveal-hud' : '#btn-pause').focus({ preventScroll: true });
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.elPauseBtn.innerHTML = paused ? ICONS.play : ICONS.pause;
    this.elPauseBtn.title = paused ? 'Продовжити (пробіл)' : 'Пауза (пробіл)';
    this.elPauseBtn.setAttribute('aria-label', paused ? 'Продовжити' : 'Пауза');
  }

  setSelectedBody(body: MassiveBody | null, showPanel = true): void {
    this.selectedBody = body;
    this.elInspector.hidden = body === null || !showPanel;
    if (body) this.q('#insp-title').textContent = body.name;
    if (this.interactCtrl.tool === 'inspect' && !this.q('#placement-banner').hidden) this.setTool('inspect');
    this.syncMatterControls();
  }

  private syncMatterControls(): void {
    const hole = this.engine.bodies.find((b) => b.active && b.kind === 'black_hole');
    const body = this.selectedBody?.active ? this.selectedBody : hole;
    const mass = this.q('#ctl-mass') as HTMLInputElement;
    const stellar = body && body.kind !== 'black_hole';
    const massLabel = stellar ? 'Маса вибраного тіла' : 'Маса чорної діри';
    this.q('#mass-label').textContent = massLabel;
    mass.setAttribute('aria-label', massLabel);
    mass.min = stellar ? '0.01' : '5';
    mass.step = stellar ? '0.01' : '0.5';
    mass.value = String(body?.mass ?? 5);
    this.q('#val-mass').textContent = body?.mass.toFixed(4) ?? '—';
    this.paintRanges();
    this.lock('mass', !body);
    this.q('#gas-title').textContent = hole ? 'Чорна діра й диск' : 'Самогравітація газу';
    for (const id of ['density', 'temp', 'visc', 'doppler', 'feed', 'tidal', 'pw', 'gw']) {
      this.lock(id, !hole);
    }
  }

  /** A setting the scene cannot use stays in its place, off, and says why. */
  private lock(id: string, locked: boolean): void {
    const input = this.q('#ctl-' + id) as HTMLInputElement;
    input.disabled = locked;
    input.closest<HTMLElement>('.control-row, .toggle-row')!.classList.toggle('locked', locked);
  }

  /** Show the values a freshly loaded scene actually runs with. */
  syncPhysicsControls(): void {
    const c = this.engine.config;
    const set = (id: string, value: number, text: string) => {
      (this.q('#ctl-' + id) as HTMLInputElement).value = String(value);
      this.q('#val-' + id).textContent = text;
    };
    const r = this.renderer.settings;
    const percent = (v: number) => `${Math.round(v * 100)}%`;
    set('g', c.G, c.G.toFixed(2));
    this.speedScale(10);
    set('pcount', this.engine.targetParticleCount, this.engine.targetParticleCount.toLocaleString('uk-UA'));
    set('detail', r.detail, percent(r.detail));
    set('density', r.diskDensity, `${r.diskDensity.toFixed(2)}×`);
    set('temp', r.diskTemperature, percent(r.diskTemperature));
    set('doppler', r.dopplerStrength, percent(r.dopplerStrength));
    set('bloom', r.glareShare, r.glareShare.toFixed(2));
    set('nebula', r.nebulaBrightness, r.nebulaBrightness.toFixed(2));
    set('stars', r.starBrightness, r.starBrightness.toFixed(2));
    set('fov', r.fov, `${Math.round(r.fov)}°`);
    (this.q('#ctl-pw') as HTMLInputElement).checked = c.usePaczynskiWiita;
    (this.q('#ctl-tidal') as HTMLInputElement).checked = c.enableTidalDisruption;
    (this.q('#ctl-drs') as HTMLInputElement).checked = r.drsEnabled;
    set('visc', c.viscosityAlpha, c.viscosityAlpha.toFixed(2));
    set('timescale', c.timeScale, `${c.timeScale}×`);
    (this.q('#ctl-feed') as HTMLInputElement).checked = c.enableAccretionFeed;
    (this.q('#ctl-gw') as HTMLInputElement).checked = c.enableGravitationalWaves;
    this.paintRanges();
  }

  /** The speed slider ends here, and its tick marks follow. */
  private speedScale(max: number): void {
    const slider = this.q('#ctl-timescale') as HTMLInputElement;
    slider.max = String(max);
    slider.parentElement!.style.setProperty('--max', String(max));
    this.paintRanges();
  }

  /** A speed the user asked for ends where this device really gets; a new scene opens it again. */
  private endSpeedAt(end: number): void {
    this.cappedFrom = this.engine.config.timeScale;
    (this.q('#ctl-timescale') as HTMLInputElement).value = String(end);
    this.speedScale(end);
    this.engine.config.timeScale = end;
  }

  /** The speed of the user or the scene, also while a slow device holds it down. */
  get chosenSpeed(): number {
    return this.cappedFrom ?? this.engine.config.timeScale;
  }

  /** The cap belongs to the scene that lagged: the next one starts from the chosen speed. */
  liftSpeedCap(): void {
    if (this.cappedFrom !== null) this.engine.config.timeScale = this.cappedFrom;
    this.cappedFrom = null;
  }

  updateTelemetry(fps: number): void {
    const metrics = this.engine.computeMetrics();
    this.markClipped();
    const slow = this.timeRate.read(this.engine.simTime, performance.now(), this.engine.config.timeScale, this.paused);
    if (this.timeRate.end !== null) this.endSpeedAt(this.timeRate.end);
    const readout = this.q('#val-timescale');
    readout.hidden = !slow;
    if (slow) readout.textContent = slow;
    this.elFps.textContent = `${Math.round(fps)}`;
    this.elFps.className = 'metric-value ready';
    this.elDrs.textContent = `${Math.round(this.renderer.drsScale * 100)}%`;
    this.elParticles.textContent = metrics.activeParticles.toLocaleString('uk-UA');
    const hole = this.selectedBody?.active && this.selectedBody.kind === 'black_hole'
      ? this.selectedBody : this.engine.bodies.find((b) => b.active && b.kind === 'black_hole');
    this.elMass.parentElement!.style.display = hole ? '' : 'none';
    this.elMass.textContent = hole ? `${hole.mass.toFixed(4)} од. · ${hole.absorbedCount}` : '';
    this.elDrift.textContent = metrics.initialEnergy ? metrics.relativeEnergyDrift.toExponential(2) : '—';
    this.elDrift.className = 'metric-value';
    this.elModel.textContent = !hole ? 'Самогравітація'
      : this.engine.config.usePaczynskiWiita ? 'Пачинський–Віїта' : 'Ньютон';
    this.elDistance.textContent = `${this.renderer.camera.position.length().toFixed(1)} / ${SCENE_RADIUS} од.`;
    this.q('#val-mass').textContent = (this.selectedBody ?? hole)?.mass.toFixed(4) ?? '—';

    if (this.selectedBody && this.selectedBody.active) {
      const b = this.selectedBody;
      const speed = Math.hypot(b.velX, b.velY, b.velZ);
      this.elInspectorBody.innerHTML = `
        <div class="inspector-kv"><span>Маса</span><strong>${b.mass.toFixed(4)} од.</strong></div>
        <div class="inspector-kv"><span>${b.kind === 'black_hole' ? 'Радіус Rₛ' : 'Радіус'}</span><strong>${b.radius.toFixed(3)} од.</strong></div>
        <div class="inspector-kv"><span>Положення</span><strong>${b.posX.toFixed(1)}, ${b.posY.toFixed(1)}, ${b.posZ.toFixed(1)} од.</strong></div>
        <div class="inspector-kv"><span>Швидкість</span><strong>${speed.toFixed(3)} од./с (v/c=${(speed / this.engine.config.c).toFixed(2)})</strong></div>
        ${b.kind === 'black_hole' ? `<div class="inspector-kv"><span>Поглинуто</span><strong>${b.absorbedCount}</strong></div>` : ''}
      `;
    }
  }

  private getStoredPresets(): Record<string, UserPresetPayload> {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Record<string, UserPresetPayload>) : {};
    } catch {
      return {};
    }
  }

  private refreshPresetList(): void {
    const presets = this.getStoredPresets();
    const names = Object.keys(presets);
    this.elPresetSelect.replaceChildren(
      new Option('— Збережені набори —', ''),
      ...names.map((name) => new Option(name, name)),
    );
    this.syncPresetControls();
  }

  private syncPresetControls(): void {
    const load = this.q('#btn-preset-load') as HTMLButtonElement;
    load.disabled = !this.elPresetSelect.value;
    load.title = load.disabled ? 'Виберіть збережений набір' : '';
  }

  private buildPresetPayload(name: string): UserPresetPayload {
    return {
      name,
      sceneId: this.activeSceneId,
      particleCount: this.engine.targetParticleCount,
      physics: {
        G: this.engine.config.G,
        usePaczynskiWiita: this.engine.config.usePaczynskiWiita,
        enableAccretionFeed: this.engine.config.enableAccretionFeed,
        enableTidalDisruption: this.engine.config.enableTidalDisruption,
        enableGravitationalWaves: this.engine.config.enableGravitationalWaves,
        viscosityAlpha: this.engine.config.viscosityAlpha,
        timeScale: this.cappedFrom ?? this.engine.config.timeScale,
      },
      render: { ...this.renderer.settings },
    };
  }

  private applyPresetPayload(payload: UserPresetPayload): void {
    // The preset's speed is the new choice: an older capped one must not come back over it.
    this.cappedFrom = null;
    // Orbit speeds depend on G and the force law, so they go in before the load.
    Object.assign(this.engine.config, payload.physics);
    Object.assign(this.renderer.settings, payload.render, { horizonScale: 1, diskThickness: 1 });
    this.renderer.setDetail(this.renderer.settings.detail);
    this.setActiveScene(payload.sceneId);
    this.cb.onSelectScene(payload.sceneId);
    this.cb.onParticleCountChange(payload.particleCount);
    // Loading a scene sets its own regime, so the saved physics goes on top.
    Object.assign(this.engine.config, payload.physics);
    this.engine.initializeState();
    this.syncPhysicsControls();
  }

  private saveCurrentPreset(): void {
    const name = `Набір ${new Date().toLocaleTimeString('uk-UA')}`;
    const all = this.getStoredPresets();
    all[name] = this.buildPresetPayload(name);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
      this.refreshPresetList();
      this.elPresetSelect.value = name;
      this.syncPresetControls();
    } catch {
      // Ignore storage quota errors gracefully
    }
  }

  private loadSelectedPreset(): void {
    const name = this.elPresetSelect.value;
    if (!name) return;
    const all = this.getStoredPresets();
    if (all[name]) {
      this.applyPresetPayload(all[name]);
    }
  }

  private exportJson(): void {
    const payload = this.buildPresetPayload(`einhole_${this.activeSceneId}`);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `einhole-preset-${this.activeSceneId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  private async importJson(file: File): Promise<void> {
    const chosenBefore = ++this.choices;
    try {
      const text = await file.text();
      if (this.choices !== chosenBefore) return;
      const parsed = JSON.parse(text) as UserPresetPayload;
      if (parsed && parsed.sceneId && parsed.render && parsed.physics) {
        this.applyPresetPayload(parsed);
      }
    } catch {
      // Ignore malformed JSON gracefully
    }
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.clearTimeout(this.revealTimer);
    window.clearTimeout(this.soundTimer);
    cancelAnimationFrame(this.glowFrame);
    this.soundEvents.abort();
    this.root.innerHTML = '';
  }
}
