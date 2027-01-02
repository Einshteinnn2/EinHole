import type { PhysicsEngine } from '../physics/engine.ts';
import { TimeRate } from './time-rate';
import { SettingsControls } from './settingsControls.ts';
import { SCENE_RADIUS, type BodyKind, type ImpulseMode, type MassiveBody } from '../physics/types.ts';
import type { RelativisticRenderer } from '../render/pipeline.ts';
import type { ScenePresetId } from '../scenes/presets.ts';
import { CameraController, type CameraMode } from '../controls/cameraController.ts';
import { InteractionController, type InteractionTool } from '../controls/interactionController.ts';
import type { MusicPlayer } from '../audio/music.ts';
import { BODIES, hudMarkup, ICONS, type Sheet } from './hudMarkup.ts';
import { SoundPanel } from './soundPanel.ts';
import { PresetPanel } from './presetPanel.ts';

import { type SettingsStore } from '../state/settings.ts';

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
  private sound!: SoundPanel;
  private readonly controls: SettingsControls;
  private readonly events = new AbortController();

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
  private paused = false;
  private readonly timeRate = new TimeRate();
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
    settings: SettingsStore,
    cb: HudCallbacks
  ) {
    this.root = root;
    this.engine = engine;
    this.renderer = renderer;
    this.cameraCtrl = cameraCtrl;
    this.interactCtrl = interactCtrl;
    this.music = music;
    this.cb = cb;

    this.controls = new SettingsControls({
      q: (selector) => this.q(selector),
      engine, renderer, settings, cb,
      selected: () => this.selectedBody,
      sceneId: () => this.activeSceneId,
      paintRanges: () => this.paintRanges(),
      setVolume: (volume) => this.sound.setVolume(volume),
    });

    this.buildDom();
    this.bindEvents();
    this.setPaused(false);
    this.paintRanges();
    settings.subscribe((s) => s.speed, () => this.controls.renderSpeed());
    this.controls.renderSpeed();

    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        if (this.sound.escape()) return;
        if (this.openSheet) this.toggleSheet(this.openSheet, true);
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

  }

  private q(sel: string): HTMLElement {
    const el = this.root.querySelector(sel);
    if (!el) throw new Error(`Missing HUD element: ${sel}`);
    return el as HTMLElement;
  }

  private bindEvents(): void {
    this.q('#btn-hide-hud').addEventListener('click', (e) => {
      this.toggleHud();
      // A click from the keyboard keeps the focus, so Enter goes there and back. A pointer leaves Space to pause.
      if ((e as MouseEvent).detail === 0) this.q('#btn-hide-hud').focus({ preventScroll: true });
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-open]').forEach((button) => {
      button.setAttribute('aria-expanded', 'false');
      button.addEventListener('click', () => {
        const sheet = button.dataset.open as Sheet;
        // A running tool was started here, so it is cancelled here.
        if (sheet === 'create' && this.interactCtrl.tool !== 'inspect') return this.setTool('inspect');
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
    this.root.querySelectorAll<HTMLButtonElement>('[data-scene]').forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.scene as ScenePresetId;
        this.setTool('inspect');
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
      // Free flight looks where it was steered, not at a centre: only orbit can show this one.
      if (this.cameraCtrl.mode === 'free') {
        this.setActiveChoice('[data-cam]', (option) => option.dataset.cam === 'orbit');
        this.cameraCtrl.setMode('orbit');
      }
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

    this.controls.bind();

    this.sound = new SoundPanel(this.root, this.music, {
      onSoundChosen: () => this.cb.onSoundChosen(),
      showTracks: () => { if (this.openSheet !== 'tracks') this.toggleSheet('tracks', false); },
      paintRanges: () => this.paintRanges(),
    });
    this.bindScrollCue();

    new PresetPanel(this.root, {
      build: (name) => this.controls.buildPreset(name),
      apply: (payload) => this.controls.applyPreset(payload),
      sceneId: () => this.activeSceneId,
      choice: () => this.choices,
      claimChoice: () => ++this.choices,
    });
  }

  /** Background music: the shuffled playlist, without touching the picture. */
  startMusic(): Promise<boolean> {
    return this.sound.start();
  }

  /** Marks an open panel that has more below: a scrollbar cannot be counted on, phones hide it. */
  private bindScrollCue(): void {
    const { signal } = this.events;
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

  /** The scene that now runs, marked in the list. */
  showScene(id: ScenePresetId): void {
    this.activeSceneId = id;
    this.setActiveChoice('[data-scene]', (button) => button.dataset.scene === id);
  }

  private toggleSheet(sheet: Sheet, close: boolean, trigger?: HTMLButtonElement): void {
    const previous = this.sheetTrigger;
    if (!close) this.sound.setOpen(false);
    this.openSheet = close ? null : sheet;
    this.sheetTrigger = close ? null : trigger ?? null;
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
    // What the tool holds; the control test reads it.
    this.q('#placement-banner').dataset.impulse = this.interactCtrl.impulseConfig.mode;
    const create = this.q('[data-open="create"]');
    const label = isPointerTool ? 'Скасувати' : 'Створити';
    create.innerHTML = isPointerTool ? ICONS.close : ICONS.create;
    create.setAttribute('aria-label', label);
    create.title = label;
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
    const button = this.q('#btn-hide-hud');
    button.classList.add('reveal-pulse');
    this.revealTimer = window.setTimeout(() => button.classList.remove('reveal-pulse'), 1000);
  }

  toggleHud(): void {
    if (this.openSheet) this.toggleSheet(this.openSheet, true);
    if (this.interactCtrl.tool !== 'inspect') this.setTool('inspect');
    this.sound.setOpen(false);
    this.hudHidden = !this.hudHidden;
    this.root.classList.toggle('hud-hidden', this.hudHidden);
    // The same button, at the same place, brings the interface back.
    const button = this.q('#btn-hide-hud');
    const label = this.hudHidden ? 'Показати інтерфейс' : 'Приховати інтерфейс';
    button.innerHTML = this.hudHidden ? ICONS.eye : ICONS.eyeOff;
    button.setAttribute('aria-label', label);
    button.title = `${label} (H)`;
    this.q(this.hudHidden ? '#btn-hide-hud' : '#btn-pause').focus({ preventScroll: true });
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
    this.controls.syncMatter();
  }

  /** Show the values a freshly loaded scene actually runs with. */
  syncPhysicsControls(): void {
    this.controls.syncPhysics();
  }

  updateTelemetry(fps: number): void {
    const metrics = this.engine.computeMetrics();
    this.markClipped();
    const slow = this.timeRate.read(this.engine.simTime, performance.now(), this.engine.config.timeScale, this.paused);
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

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.clearTimeout(this.revealTimer);
    this.sound.dispose();
    this.events.abort();
    this.root.innerHTML = '';
  }
}
