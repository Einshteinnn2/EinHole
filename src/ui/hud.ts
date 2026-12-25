import { PhysicsEngine } from '../physics/engine.ts';
import { DEFAULT_PARTICLE_COUNT, MAX_PARTICLES, SCENE_RADIUS, type BodyKind, type ImpulseMode, type MassiveBody } from '../physics/types.ts';
import { RelativisticRenderer } from '../render/pipeline.ts';
import { SCENE_PRESETS, type ScenePresetId } from '../scenes/presets.ts';
import { CameraController, type CameraMode } from '../controls/cameraController.ts';
import { InteractionController, type InteractionTool } from '../controls/interactionController.ts';
import {
  AudioModulationConfig,
  FileAudioSource,
  MicrophoneAudioSource,
} from '../audio/audioSource.ts';
import { DEFAULT_MUFFLE, DEFAULT_VOLUME, TRACKS } from '../audio/tracks.ts';

const DEFAULT_CAMERA_SPEED = 18;
const STORAGE_KEY = 'einhole_user_presets_v1';
const PLAYLIST_KEY = 'einhole_youtube_playlist_v1';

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
  onStepForward: () => void;
  onParticleCountChange: (count: number) => void;
  onFocusBarycenter: () => void;
  onFocusBlackHole: () => void;
  onResetSettings: () => void;
  onSoundPaused: () => void;
  onAudioSourceChange: (source: 'none' | 'file' | 'mic') => Promise<void>;
}

const ICONS = {
  music: '<svg viewBox="0 0 24 24"><path d="M9 18V6l10-2v11"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="15" r="2.5"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M9 18V6l10-2v11"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="15" r="2.5"/><path d="M3 3l18 18"/></svg>',
  brand: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6"/><ellipse cx="12" cy="12" rx="11" ry="3.4" transform="rotate(-30 12 12)"/></svg>',
  play: '<svg viewBox="0 0 24 24"><polygon points="8,5 19,12 8,19"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="7" y="5" width="3" height="14" rx="1"/><rect x="14" y="5" width="3" height="14" rx="1"/></svg>',
  step: '<svg viewBox="0 0 24 24"><path d="m6 5 10 7-10 7Zm13 1v12"/></svg>',
  reset: '<svg viewBox="0 0 24 24"><path d="M4 11a8 8 0 1 1 1.5 6M4 5v6h6"/></svg>',
  sliders: '<svg viewBox="0 0 24 24"><path d="M4 7h6m4 0h6M4 17h10m4 0h2"/><circle cx="12" cy="7" r="2"/><circle cx="16" cy="17" r="2"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3-6 10-6 10 6 10 6-3 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/></svg>',
  scenes: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="3"/><path d="m5 16 5-5 4 4 2-2 3 3"/><path d="M15 9h.01"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M3 9V5h4m10 0h4v4m0 6v4h-4M7 19H3v-4"/><circle cx="12" cy="12" r="3"/></svg>',
  create: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M8.5 12h7M12 8.5v7"/></svg>',
  more: '<svg viewBox="0 0 24 24"><path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="2.8"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="m7 7 10 10M17 7 7 17"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"/></svg>',
  planet: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6"/><path d="M7 14c3 1 8 1 11-3"/></svg>',
};
const BODIES = {
  black_hole: { label: 'Чорна діра', mass: 12, icon: ICONS.brand },
  star: { label: 'Зоря', mass: 1.5, icon: ICONS.star },
  planet: { label: 'Планета', mass: 0.15, icon: ICONS.planet },
} satisfies Record<BodyKind, { label: string; mass: number; icon: string }>;
const SCENE_NOTES: Record<ScenePresetId, string> = {
  gargantua: 'Чорна діра з акреційним диском і близькою зорею',
  binary: 'Дві чорні діри зі спільним диском',
  tidal_collision: 'Зближення скупчень і припливні хвости',
  cloud: 'Стиснення холодної газової хмари під дією власної гравітації',
};
const CAMERAS: Record<CameraMode, string> = {
  orbit: 'Орбіта',
  free: 'Вільний політ',
  static: 'Нерухома',
  cinematic: 'Автопілот',
};
type Sheet = 'scenes' | 'camera' | 'create' | 'settings' | 'telemetry' | 'simulation';

function sheetHeader(id: Sheet, title: string): string {
  return `<div class="sheet-header"><h2 id="title-${id}">${title}</h2>
    <button class="btn icon-only" type="button" data-close-sheet aria-label="Закрити">${ICONS.close}</button>
  </div>`;
}

export class HudController {
  private readonly root: HTMLElement;
  private readonly engine: PhysicsEngine;
  private readonly renderer: RelativisticRenderer;
  private readonly cameraCtrl: CameraController;
  private readonly interactCtrl: InteractionController;
  private readonly audioConfig: AudioModulationConfig;
  private readonly fileAudio: FileAudioSource;
  private readonly micAudio: MicrophoneAudioSource;
  private readonly cb: HudCallbacks;

  private activeSceneId: ScenePresetId = 'gargantua';
  private selectedBody: MassiveBody | null = null;
  private hudHidden = false;
  private openSheet: Sheet | null = null;
  private sheetTrigger: HTMLButtonElement | null = null;
  private revealTimer = 0;
  private micActive = false;
  /** Masses before the user moved the slider, for the defaults button. */
  private readonly editedMasses = new Map<MassiveBody, number>();
  private microphonePermission: PermissionStatus | null = null;
  private readonly permissionEvents = new AbortController();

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
  private elAudioStatus!: HTMLElement;
  private elAudioSeek!: HTMLInputElement;
  private elPresetSelect!: HTMLSelectElement;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(
    root: HTMLElement,
    engine: PhysicsEngine,
    renderer: RelativisticRenderer,
    cameraCtrl: CameraController,
    interactCtrl: InteractionController,
    audioConfig: AudioModulationConfig,
    fileAudio: FileAudioSource,
    micAudio: MicrophoneAudioSource,
    cb: HudCallbacks
  ) {
    this.root = root;
    this.engine = engine;
    this.renderer = renderer;
    this.cameraCtrl = cameraCtrl;
    this.interactCtrl = interactCtrl;
    this.audioConfig = audioConfig;
    this.fileAudio = fileAudio;
    this.micAudio = micAudio;
    this.cb = cb;

    this.buildDom();
    this.bindEvents();
    this.setPaused(false);
    void this.watchMicrophonePermission();
    this.syncAudioControls();

    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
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
    const r = this.renderer.settings;
    const p = this.engine.config;

    this.root.innerHTML = `
      <button class="btn icon-only hud-reveal-pill" id="btn-reveal-hud" aria-label="Показати інтерфейс" title="Показати інтерфейс (H)">${ICONS.eye}</button>
      <header class="hud-topbar">
        <div class="scene-status">
          <span class="brand-mark" title="EinHole" aria-label="EinHole">${ICONS.brand}</span>
          <button class="btn scene-picker" id="scene-name" data-open="scenes" aria-controls="sheet-scenes">${SCENE_PRESETS[0].title}</button>
        </div>
        <div class="hud-actions">
          <button class="btn telemetry-button" type="button" data-open="telemetry" aria-controls="sheet-telemetry" aria-label="Телеметрія">
            <span class="status-dot"></span><span class="fps-readout"><span class="metric-value" id="tel-fps">—</span> <small>FPS</small></span>
          </button>
          <button class="btn icon-only music-button" type="button" id="btn-music" data-music></button>
          <button class="btn icon-only playback-button" id="btn-pause">${ICONS.pause}</button>
          <button class="btn icon-only" type="button" data-open="simulation" aria-controls="sheet-simulation" aria-label="Керування симуляцією" title="Керування симуляцією">${ICONS.more}</button>
        </div>
      </header>
      <section class="hud-sheet sheet-top" id="sheet-telemetry" data-sheet="telemetry" aria-labelledby="title-telemetry" hidden>
        ${sheetHeader('telemetry', 'Телеметрія')}
        <dl class="telemetry-grid">
          <div class="metric-item"><dt>Масштаб рендерингу</dt><dd id="tel-drs">—</dd></div>
          <div class="metric-item"><dt>Частинки газу</dt><dd id="tel-particles">—</dd></div>
          <div class="metric-item" title="Відносна зміна енергії тіл без газу"><dt>|ΔE/E₀| тіл</dt><dd id="tel-drift">—</dd></div>
          <div class="metric-item"><dt>Модель тяжіння</dt><dd id="tel-model">—</dd></div>
          <div class="metric-item"><dt>Маса ЧД · захоплено</dt><dd id="tel-mass">—</dd></div>
          <div class="metric-item"><dt>Відстань · межа</dt><dd id="tel-distance">—</dd></div>
        </dl>
      </section>
      <section class="hud-sheet sheet-top" id="sheet-simulation" data-sheet="simulation" aria-labelledby="title-simulation" hidden>
        ${sheetHeader('simulation', 'Симуляція')}
        <div class="sheet-body">
          <button class="btn choice" id="btn-step">${ICONS.step} Призупинити й зробити крок</button>
          <button class="btn choice" id="btn-reset">${ICONS.reset} Перезапустити сцену</button>
          <button class="btn choice" id="btn-hide-hud" title="Приховати інтерфейс (H)">${ICONS.eye} Приховати інтерфейс</button>
        </div>
      </section>
      <aside class="hud-sheet settings-sheet" id="settings-panel" data-sheet="settings" aria-labelledby="title-settings" hidden>
        ${sheetHeader('settings', 'Налаштування')}
        <div class="mode-tabs" role="group" aria-label="Рівень налаштувань">
          <button class="mode-tab active" data-panel-mode="basic" aria-pressed="true">Основні</button>
          <button class="mode-tab" data-panel-mode="advanced" aria-pressed="false">Розширені</button><button class="mode-tab" data-panel-mode="audio" aria-pressed="false">Звук</button>
        </div>
        <div class="panel-body">
          <div class="control-group" data-basic>
            <div class="section-title" id="gas-title">Чорна діра й диск</div>
            <div class="control-row" title="Маса задає тяжіння та горизонт Rₛ = 2GM/c²">
              <div class="control-row-head"><span id="mass-label">Маса чорної діри</span><span class="control-val" id="val-mass">25.0</span></div>
              <input type="range" id="ctl-mass" min="5" max="60" step="0.5" value="25" />
            </div>
            <div class="control-row" title="Скільки пилу, уламків і газу рахувати; сцена не перезапускається">
              <div class="control-row-head"><span>Мікрообʼєкти</span><span class="control-val" id="val-pcount">${DEFAULT_PARTICLE_COUNT.toLocaleString('uk-UA')}</span></div>
              <input type="range" id="ctl-pcount" min="2000" max="${MAX_PARTICLES}" step="1000" value="${DEFAULT_PARTICLE_COUNT}" />
            </div>
            <div class="control-row" title="Роздільність променів і дрібні деталі; нижче означає легше для пристрою">
              <div class="control-row-head"><span>Деталізація</span><span class="control-val" id="val-detail">${Math.round(r.detail * 100)}%</span></div>
              <input type="range" id="ctl-detail" min="0.5" max="1.5" step="0.1" value="${r.detail}" />
            </div>
            <div class="control-row" title="Маса газу: самогравітація та оптична товща диска">
              <div class="control-row-head"><span>Маса диска</span><span class="control-val" id="val-density">${r.diskDensity.toFixed(2)}×</span></div>
              <input type="range" id="ctl-density" min="0.2" max="2.5" step="0.05" value="${r.diskDensity}" />
            </div>
            <div class="control-row" title="Спектр Планка; товщина диска H ∝ √T">
              <div class="control-row-head"><span>Температура диска</span><span class="control-val" id="val-temp">${Math.round(r.diskTemperature * 100)}%</span></div>
              <input type="range" id="ctl-temp" min="0.5" max="2" step="0.05" value="${r.diskTemperature}" />
            </div>
            <div class="control-row" title="α Шакури–Сюняєва: газ дрейфує всередину зі швидкістю 1.5α(H/r)²v">
              <div class="control-row-head"><span>Вʼязкість α (акреція)</span><span class="control-val" id="val-visc">${p.viscosityAlpha.toFixed(2)}</span></div>
              <input type="range" id="ctl-visc" min="0" max="1" step="0.05" value="${p.viscosityAlpha}" />
            </div>
          </div>

          <div class="control-group" data-advanced-only hidden>
            <div class="section-title">Фізична модель</div>
            <div class="model-note">
              Усі тіла та газ притягуються взаємно. Зорі й планети рве припливна сила біля межі Роша. Пари чорних дір втрачають енергію на гравітаційні хвилі та зливаються. Радіус сцени: ${SCENE_RADIUS} одиниць.
            </div>

            <label class="toggle-row" title="Наближення сили тяжіння поблизу чорної діри">
              <span>Потенціал Пачинського–Віїти</span>
              <input type="checkbox" id="ctl-pw" ${p.usePaczynskiWiita ? 'checked' : ''} />
            </label>

            <label class="toggle-row" title="Після захоплення додавати новий газ із зовнішнього джерела">
              <span>Зовнішнє живлення диска</span>
              <input type="checkbox" id="ctl-feed" ${p.enableAccretionFeed ? 'checked' : ''} />
            </label>

            <label class="toggle-row" title="Руйнування зір у межах радіуса Роша">
              <span>Припливне руйнування</span>
              <input type="checkbox" id="ctl-tidal" ${p.enableTidalDisruption ? 'checked' : ''} />
            </label>

            <label class="toggle-row" title="Орбіти пар чорних дір стискаються за формулою Пітерса">
              <span>Гравітаційні хвилі</span>
              <input type="checkbox" id="ctl-gw" ${p.enableGravitationalWaves ? 'checked' : ''} />
            </label>

            <div class="control-row" title="Гравітаційна стала G в одиницях симуляції">
              <div class="control-row-head"><span>Стала G</span><span class="control-val" id="val-g">${p.G.toFixed(2)}</span></div>
              <input type="range" id="ctl-g" min="0.2" max="3.0" step="0.05" value="${p.G}" />
            </div>
          </div>

          <div class="control-group" data-advanced-only hidden>
            <div class="section-title">Оптика й камера</div>

            <div class="control-row" title="Релятивістське підсилення g³ та червоний зсув; 100% відповідає фізиці">
              <div class="control-row-head"><span>Ефект Доплера</span><span class="control-val" id="val-doppler">${Math.round(r.dopplerStrength * 100)}%</span></div>
              <input type="range" id="ctl-doppler" min="0" max="1" step="0.02" value="${r.dopplerStrength}" />
            </div>
            <div class="control-row" title="Оптика камери: ореоли навколо яскравого">
              <div class="control-row-head"><span>HDR-світіння</span><span class="control-val" id="val-bloom">${r.bloomIntensity.toFixed(2)}</span></div>
              <input type="range" id="ctl-bloom" min="0" max="1.5" step="0.02" value="${r.bloomIntensity}" />
            </div>

            <div class="control-row" title="Яскравість галактичного пилу й туманності">
              <div class="control-row-head"><span>Яскравість туманності</span><span class="control-val" id="val-nebula">${r.nebulaBrightness.toFixed(2)}</span></div>
              <input type="range" id="ctl-nebula" min="0" max="2.5" step="0.05" value="${r.nebulaBrightness}" />
            </div>

            <div class="control-row" title="Яскравість поля зір із гравітаційним лінзуванням">
              <div class="control-row-head"><span>Яскравість зір</span><span class="control-val" id="val-stars">${r.starBrightness.toFixed(2)}</span></div>
              <input type="range" id="ctl-stars" min="0" max="2.5" step="0.05" value="${r.starBrightness}" />
            </div>

            <div class="control-row" title="Вертикальний кут огляду камери у градусах">
              <div class="control-row-head"><span>Кут огляду камери</span><span class="control-val" id="val-fov">${r.fov}°</span></div>
              <input type="range" id="ctl-fov" min="30" max="90" step="1" value="${r.fov}" />
            </div>

            <div class="control-row" title="Швидкість вільного польоту камери">
              <div class="control-row-head"><span>Швидкість камери</span><span class="control-val" id="val-camspeed">${this.cameraCtrl.moveSpeed.toFixed(0)}</span></div>
              <input type="range" id="ctl-camspeed" min="2" max="120" step="1" value="${this.cameraCtrl.moveSpeed}" />
            </div>

            <label class="toggle-row" title="Автоматична зміна роздільності для підтримання 60 FPS">
              <span>Динамічна роздільність</span>
              <input type="checkbox" id="ctl-drs" ${r.drsEnabled ? 'checked' : ''} />
            </label>
          </div>

          <div class="control-group" data-audio hidden>
            <div class="section-title">Музика</div>
            <div class="control-row">
              <div class="control-row-head"><span>Трек</span></div>
              <select class="ui-input" id="ctl-track" aria-label="Трек">
                ${TRACKS.map((t, i) => `<option value="${i}">${t.title}</option>`).join('')}
                <option value="-1" disabled>Власний файл</option>
              </select>
            </div>
            <div class="control-row">
              <div class="control-row-head"><span>Гучність</span><span class="control-val" id="val-volume">${Math.round(DEFAULT_VOLUME * 100)}%</span></div>
              <input type="range" id="ctl-volume" min="0" max="1" step="0.02" value="${DEFAULT_VOLUME}" />
            </div>
            <div class="control-row">
              <div class="control-row-head"><span>Приглушення</span><span class="control-val" id="val-muffle">${Math.round(DEFAULT_MUFFLE * 100)}%</span></div>
              <input type="range" id="ctl-muffle" min="0" max="1" step="0.02" value="${DEFAULT_MUFFLE}" />
            </div>
            <div class="control-row" title="Звук змінює світіння та турбулентність диска">
              <div class="control-row-head"><span>Чутливість до звуку</span><span class="control-val" id="val-audio-react">0%</span></div>
              <input type="range" id="ctl-audio-react" min="0" max="1" step="0.02" value="0" />
            </div>
            <div class="row-inline">
              <label class="btn file-button" title="Вибрати локальний аудіофайл">
                Файл
                <input type="file" id="ctl-audio-file" accept="audio/*" aria-label="Вибрати аудіофайл" />
              </label>
              <button class="btn" id="btn-audio-play" title="Відтворити або призупинити аудіофайл">Відтворити</button>
              <button class="btn" id="btn-audio-mic" title="Підключити мікрофон">Мікрофон</button>
              <button class="btn" id="btn-audio-stop" title="Вимкнути звук">Стоп</button>
            </div>
            <input type="range" id="ctl-audio-seek" aria-label="Позиція відтворення" min="0" max="1" step="0.005" value="0" title="Позиція відтворення" />
            <div class="audio-status" id="audio-status" role="status">Виберіть аудіофайл або ввімкніть мікрофон</div>
          </div>

          <div class="control-group" data-audio hidden>
            <div class="section-title">YouTube</div>
            <label for="ctl-playlist">Посилання на плейлист або його ID</label>
            <input class="ui-input" id="ctl-playlist" type="text" autocapitalize="off" autocomplete="off" spellcheck="false" aria-describedby="playlist-status" />
            <p class="audio-status" id="playlist-status" role="status"></p>
            <div class="row-inline">
              <a class="btn" id="btn-playlist-open" role="link" target="_blank" rel="noopener noreferrer" aria-disabled="true" tabindex="-1">Відкрити в YouTube</a>
              <button class="btn" id="btn-playlist-clear" disabled>Очистити</button>
            </div>
          </div>

          <div class="control-group" data-advanced-only hidden>
            <div class="section-title">Збережені набори</div>
            <select class="ui-select" id="preset-select" aria-label="Збережені набори">
              <option value="">— Збережені набори —</option>
            </select>
            <div class="row-inline">
              <button class="btn" id="btn-preset-save">Зберегти</button>
              <button class="btn" id="btn-preset-load">Завантажити</button>
            </div>
            <div class="row-inline">
              <button class="btn" id="btn-preset-export">Експорт JSON</button>
              <label class="btn file-button">
                Імпорт JSON
                <input type="file" id="ctl-preset-import" accept=".json,application/json" aria-label="Імпортувати JSON" />
              </label>
            </div>
          </div>
        </div>
        <button class="btn choice" type="button" id="btn-defaults">${ICONS.reset} Скинути налаштування</button>
      </aside>

      <section class="hud-inspector hud-sheet" id="body-inspector" aria-labelledby="insp-title" hidden>
        <div class="sheet-header">
          <h2 id="insp-title">Вибране тіло</h2>
          <button class="btn icon-only" id="btn-insp-close" aria-label="Закрити огляд тіла">${ICONS.close}</button>
        </div>
        <div class="sheet-body">
          <div id="insp-content"></div>
          <button class="btn choice" id="btn-insp-bary">${ICONS.camera} До центра мас</button>
        </div>
      </section>
      <section class="hud-sheet dock-sheet" id="sheet-scenes" data-sheet="scenes" aria-labelledby="title-scenes" hidden>
        ${sheetHeader('scenes', 'Сцени')}
        <div class="sheet-body">
          ${SCENE_PRESETS.map((scene, index) => `
            <button class="btn choice scene-choice ${index === 0 ? 'active' : ''}" data-scene="${scene.id}" aria-pressed="${index === 0}">
              <span class="choice-symbol">${ICONS.scenes}</span>
              <span class="choice-text"><strong>${scene.title}</strong><small>${SCENE_NOTES[scene.id]}</small></span>
            </button>`).join('')}
        </div>
      </section>
      <section class="hud-sheet dock-sheet" id="sheet-camera" data-sheet="camera" aria-labelledby="title-camera" hidden>
        ${sheetHeader('camera', 'Камера')}
        <div class="sheet-body">
          ${Object.entries(CAMERAS).map(([mode, label]) => `
            <button class="btn choice ${mode === 'orbit' ? 'active' : ''}" data-cam="${mode}" aria-pressed="${mode === 'orbit'}">
              ${label}
              ${mode === 'free' ? '<small id="flight-hint">WASD · Q/E · Shift</small>' : ''}
            </button>`).join('')}
          <button class="btn choice" id="btn-cam-bary">${ICONS.camera} До центра мас</button>
        </div>
      </section>
      <section class="hud-sheet dock-sheet" id="sheet-create" data-sheet="create" aria-labelledby="title-create" hidden>
        ${sheetHeader('create', 'Створити тіло')}
        <div class="sheet-body">
          ${Object.entries(BODIES).map(([kind, body]) => `
            <button class="btn choice" data-create="${kind}">${body.icon} ${body.label}</button>`).join('')}
          <details class="tool-details">
            <summary>Імпульс для газу</summary>
            <div class="tool-fields">
              <select class="ui-select" id="ctl-tool-sub" aria-label="Тип імпульсу">
                <option value="swirl">Закрутити</option>
                <option value="attract">Притягнути</option>
                <option value="repel">Відштовхнути</option>
              </select>
              <button class="btn" data-tool="impulse">Увімкнути</button>
            </div>
          </details>
        </div>
      </section>
      <div class="placement-banner" id="placement-banner" hidden>
        <div role="status">
          <strong id="placement-name"></strong>
          <p id="placement-hint"></p>
        </div>
        <button class="btn" id="btn-cancel-placement">Скасувати</button>
      </div>
      <div class="hud-timebar">
        <label for="ctl-timescale">Час</label>
        <input type="range" id="ctl-timescale" min="0.05" max="10" step="0.05" value="${p.timeScale}" />
        <span class="control-val" id="val-timescale">${p.timeScale.toFixed(2)}×</span>
        <button class="btn icon-only" type="button" id="btn-focus-hole" aria-label="До чорної діри №1" title="До чорної діри №1">${ICONS.brand}</button>
      </div>
      <nav class="hud-bottom-dock" aria-label="Керування сценою">
        <button class="btn dock-button" data-open="scenes" aria-controls="sheet-scenes">${ICONS.scenes}<span>Сцени</span></button>
        <button class="btn dock-button" data-open="camera" aria-controls="sheet-camera">${ICONS.camera}<span>Камера</span></button>
        <button class="btn dock-button" data-open="create" aria-controls="sheet-create">${ICONS.create}<span>Створити</span></button>
        <button class="btn dock-button" data-open="settings" aria-controls="settings-panel">${ICONS.sliders}<span>Параметри</span></button>
      </nav>
    `;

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
    this.elAudioStatus = this.q('#audio-status');
    this.elAudioSeek = this.q('#ctl-audio-seek') as HTMLInputElement;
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
        const mode = button.dataset.panelMode;
        this.setActiveChoice('[data-panel-mode]', (option) => option === button);
        this.root.querySelectorAll<HTMLElement>('[data-basic], [data-audio], [data-advanced-only]').forEach((group) => {
          // Every tab shows only its own settings.
          const own = mode === 'audio' ? 'data-audio' : mode === 'basic' ? 'data-basic' : 'data-advanced-only';
          group.hidden = !group.hasAttribute(own);
        });
        this.q('.panel-body').scrollTop = 0;
      });
    });
    this.root.querySelectorAll<HTMLInputElement>('.control-row input[type="range"]').forEach((input) => {
      const label = input.closest('.control-row')?.querySelector('.control-row-head span');
      if (label?.textContent) input.setAttribute('aria-label', label.textContent);
    });

    // Time controls
    this.elPauseBtn.addEventListener('click', () => this.setPaused(this.cb.onTogglePause()));
    this.q('#btn-step').addEventListener('click', () => this.cb.onStepForward());
    this.q('#btn-reset').addEventListener('click', () => this.cb.onResetScene());
    this.q('#btn-focus-hole').addEventListener('click', () => {
      this.setTool('inspect');
      this.setSelectedBody(null);
      this.setActiveChoice('[data-cam]', (option) => option.dataset.cam === 'orbit');
      this.cb.onFocusBlackHole();
    });
    this.q('#btn-defaults').addEventListener('click', () => {
      for (const [body, mass] of this.editedMasses) if (body.active) body.mass = mass;
      this.editedMasses.clear();
      this.cb.onResetSettings();
      for (const [id, value] of [['#ctl-volume', DEFAULT_VOLUME], ['#ctl-muffle', DEFAULT_MUFFLE]] as const) {
        const input = this.q(id) as HTMLInputElement;
        input.value = String(value);
        input.dispatchEvent(new Event('input'));
      }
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

    bindRange('#ctl-timescale', '#val-timescale', (v) => `${v.toFixed(2)}×`, (v) => {
      this.engine.config.timeScale = v;
    });
    bindRange('#ctl-mass', '#val-mass', (v) => v.toFixed(4), (v) => {
      const target = this.selectedBody?.active ? this.selectedBody
        : this.engine.bodies.find((b) => b.active && b.kind === 'black_hole');
      if (target) {
        if (!this.editedMasses.has(target)) this.editedMasses.set(target, target.mass);
        target.mass = v;
        this.engine.syncBlackHoleRadii();
      }
    });
    bindRange('#ctl-detail', '#val-detail', (v) => `${Math.round(v * 100)}%`, (v) => {
      this.renderer.setDetail(v);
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
      this.cb.onParticleCountChange(Math.round(Number((e.target as HTMLInputElement).value)));
    });
    bindRange('#ctl-temp', '#val-temp', (v) => `${Math.round(v * 100)}%`, (v) => {
      this.renderer.settings.diskTemperature = v;
    });
    bindRange('#ctl-doppler', '#val-doppler', (v) => `${Math.round(v * 100)}%`, (v) => {
      this.renderer.settings.dopplerStrength = v;
    });
    bindRange('#ctl-bloom', '#val-bloom', (v) => v.toFixed(2), (v) => {
      this.renderer.settings.bloomIntensity = v;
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
    bindRange('#ctl-audio-react', '#val-audio-react', (v) => `${Math.round(v * 100)}%`, (v) => {
      this.audioConfig.reactivity = v;
      if (v <= 0.001) {
        this.elAudioStatus.textContent = 'Виберіть аудіофайл або ввімкніть мікрофон';
      }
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
    this.q('#btn-insp-bary').addEventListener('click', centerCamera);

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

    const track = this.q('#ctl-track') as HTMLSelectElement;
    track.addEventListener('change', async () => {
      this.fileAudio.loadTrack(Number(track.value));
      await this.setAudioSource('file');
    });
    this.fileAudio.onTrackChange = () => { track.value = String(this.fileAudio.track); };
    bindRange('#ctl-volume', '#val-volume', (v) => `${Math.round(v * 100)}%`, (v) => this.fileAudio.setVolume(v));
    bindRange('#ctl-muffle', '#val-muffle', (v) => `${Math.round(v * 100)}%`, (v) => this.fileAudio.setMuffle(v));

    (this.q('#ctl-audio-file') as HTMLInputElement).addEventListener('change', async (event) => {
      const file = (event.target as HTMLInputElement).files?.[0];
      if (!file) return;
      this.fileAudio.loadFile(file);
      this.prepareAudioReactivity();
      await this.setAudioSource('file');
    });
    const toggleMusic = async () => {
      if (this.fileAudio.on) {
        this.cb.onSoundPaused();
        this.fileAudio.stop();
        this.elAudioStatus.textContent = 'Файл на паузі';
        this.syncAudioControls();
      } else {
        await this.setAudioSource('file');
      }
    };
    this.q('#btn-music').addEventListener('click', toggleMusic);
    this.q('#btn-audio-play').addEventListener('click', toggleMusic);
    this.fileAudio.onStateChange = () => this.syncAudioControls();
    this.q('#btn-audio-mic').addEventListener('click', async () => {
      this.prepareAudioReactivity();
      await this.setAudioSource('mic');
    });
    this.q('#btn-audio-stop').addEventListener('click', () => void this.setAudioSource('none'));
    this.elAudioSeek.addEventListener('input', () => {
      this.fileAudio.seek(parseFloat(this.elAudioSeek.value));
    });
    this.bindPlaylist();

    // Presets (localStorage + JSON export/import)
    this.q('#btn-preset-save').addEventListener('click', () => this.saveCurrentPreset());
    this.q('#btn-preset-load').addEventListener('click', () => this.loadSelectedPreset());
    this.elPresetSelect.addEventListener('change', () => this.syncPresetControls());
    this.q('#btn-preset-export').addEventListener('click', () => this.exportJson());
    (this.q('#ctl-preset-import') as HTMLInputElement).addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) void this.importJson(file);
    });
  }

  /** Background music: the default track, without touching the picture. */
  async startMusic(): Promise<boolean> {
    if (!this.fileAudio.on) await this.setAudioSource('file');
    return this.fileAudio.isPlaying();
  }

  private prepareAudioReactivity(): void {
    if (this.audioConfig.reactivity > 0.01) return;
    this.audioConfig.reactivity = 0.65;
    (this.q('#ctl-audio-react') as HTMLInputElement).value = '0.65';
    this.q('#val-audio-react').textContent = '65%';
  }

  private async setAudioSource(source: 'file' | 'mic' | 'none'): Promise<void> {
    try {
      await this.cb.onAudioSourceChange(source);
      this.micActive = source === 'mic' && !this.micAudio.lastError;
      if (source === 'mic') {
        this.elAudioStatus.textContent = this.micAudio.lastError
          ? 'Не вдалося ввімкнути мікрофон. Перевірте дозвіл у браузері.'
          : 'Мікрофон активний';
      } else if (source === 'file') {
        this.elAudioStatus.textContent = this.fileAudio.fileName;
      } else {
        this.elAudioStatus.textContent = 'Звук вимкнено';
      }
    } catch {
      this.micActive = false;
      this.elAudioStatus.textContent = 'Не вдалося ввімкнути звук';
    }
    this.syncAudioControls();
  }

  private async watchMicrophonePermission(): Promise<void> {
    try {
      const permission = await navigator.permissions?.query({ name: 'microphone' });
      const { signal } = this.permissionEvents;
      if (!permission || signal.aborted) return;
      this.microphonePermission = permission;
      const sync = () => {
        this.syncAudioControls();
        if (permission.state === 'denied') {
          this.elAudioStatus.textContent = 'Доступ до мікрофона вимкнено в налаштуваннях браузера.';
        }
      };
      permission.addEventListener('change', sync, { signal });
      sync();
    } catch {
      // Some browsers can request microphone access without reporting permission in advance.
    }
  }

  private syncAudioControls(): void {
    const hasFile = Boolean(this.fileAudio.fileName);
    const playing = this.fileAudio.on;
    const music = this.q('#btn-music');
    const musicLabel = playing ? 'Вимкнути музику' : 'Увімкнути музику';
    if (music.getAttribute('aria-label') !== musicLabel) {
      music.innerHTML = playing ? ICONS.music : ICONS.mute;
      music.setAttribute('aria-label', musicLabel);
      music.title = musicLabel;
      music.setAttribute('aria-pressed', String(playing));
    }
    const play = this.q('#btn-audio-play') as HTMLButtonElement;
    const mic = this.q('#btn-audio-mic') as HTMLButtonElement;
    const stop = this.q('#btn-audio-stop') as HTMLButtonElement;
    play.disabled = !hasFile;
    play.title = hasFile ? '' : 'Спочатку виберіть аудіофайл';
    const playLabel = playing ? 'Пауза' : 'Відтворити';
    if (play.textContent !== playLabel) play.textContent = playLabel;
    this.elAudioSeek.disabled = !hasFile;
    const micDenied = this.microphonePermission?.state === 'denied';
    mic.disabled = !navigator.mediaDevices?.getUserMedia || this.micActive || micDenied;
    mic.title = !navigator.mediaDevices?.getUserMedia ? 'Мікрофон недоступний у цьому браузері'
      : micDenied ? 'Надайте доступ до мікрофона в налаштуваннях браузера'
      : this.micActive ? 'Мікрофон уже активний' : '';
    stop.disabled = !playing && !this.micActive;
    stop.title = stop.disabled ? 'Активного джерела звуку немає' : '';
  }

  private bindPlaylist(): void {
    const field = this.q('#ctl-playlist') as HTMLInputElement;
    const link = this.q('#btn-playlist-open') as HTMLAnchorElement;
    const clear = this.q('#btn-playlist-clear') as HTMLButtonElement;
    const status = this.q('#playlist-status');
    try {
      field.value = localStorage.getItem(PLAYLIST_KEY) ?? '';
    } catch {
      // The current session still works when storage is unavailable.
    }

    const update = () => {
      const value = field.value.trim();
      const id = this.playlistId(value);
      clear.disabled = field.value.length === 0;
      link.setAttribute('aria-disabled', String(!id));
      field.setAttribute('aria-invalid', String(Boolean(value) && !id));
      link.tabIndex = id ? 0 : -1;
      if (id) link.href = `https://www.youtube.com/playlist?list=${id}`;
      else link.removeAttribute('href');
      status.textContent = value && !id ? 'Введіть ID або посилання на плейлист YouTube.' : '';
      try {
        if (id) localStorage.setItem(PLAYLIST_KEY, id);
        else if (!value) localStorage.removeItem(PLAYLIST_KEY);
      } catch {
        // The link remains available in this session.
      }
    };

    field.addEventListener('input', update);
    clear.addEventListener('click', () => {
      field.value = '';
      update();
      field.focus();
    });
    update();
  }

  private playlistId(value: string): string | null {
    const isId = /^[A-Za-z0-9_-]{10,120}$/;
    if (isId.test(value)) return value;
    if (!value) return null;
    try {
      const url = new URL(value);
      const hosts = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'];
      if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.username || url.password || url.port) return null;
      if (url.pathname !== '/playlist' && url.pathname !== '/watch') return null;
      const id = url.searchParams.get('list');
      return id && isId.test(id) ? id : null;
    } catch {
      return null;
    }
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
    const scene = SCENE_PRESETS.find((preset) => preset.id === id);
    if (scene) this.q('#scene-name').textContent = scene.title;
    this.setActiveChoice('[data-scene]', (button) => button.dataset.scene === id);
  }

  private toggleSheet(sheet: Sheet, close: boolean, trigger?: HTMLButtonElement): void {
    const previous = this.sheetTrigger;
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
    this.hudHidden = !this.hudHidden;
    this.root.classList.toggle('hud-hidden', this.hudHidden);
    this.q(this.hudHidden ? '#btn-reveal-hud' : '#btn-pause').focus({ preventScroll: true });
  }

  setPaused(paused: boolean): void {
    this.elPauseBtn.innerHTML = paused ? ICONS.play : ICONS.pause;
    this.elPauseBtn.title = paused ? 'Продовжити (пробіл)' : 'Пауза (пробіл)';
    this.elPauseBtn.setAttribute('aria-label', paused ? 'Продовжити' : 'Пауза');
    this.q('#btn-step').innerHTML = ICONS.step + (paused ? ' Зробити один крок' : ' Призупинити й зробити крок');
  }

  setSelectedBody(body: MassiveBody | null): void {
    this.selectedBody = body;
    this.elInspector.hidden = body === null;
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
    mass.closest<HTMLElement>('.control-row')!.style.display = body ? '' : 'none';
    this.q('#gas-title').textContent = hole ? 'Чорна діра й диск' : 'Самогравітація газу';
    for (const id of ['density', 'temp', 'visc', 'doppler', 'feed', 'tidal', 'pw', 'gw']) {
      this.q('#ctl-' + id).closest<HTMLElement>('.control-row, .toggle-row')!.style.display = hole ? '' : 'none';
    }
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
    set('pcount', this.engine.targetParticleCount, this.engine.targetParticleCount.toLocaleString('uk-UA'));
    set('detail', r.detail, percent(r.detail));
    set('density', r.diskDensity, `${r.diskDensity.toFixed(2)}×`);
    set('temp', r.diskTemperature, percent(r.diskTemperature));
    set('doppler', r.dopplerStrength, percent(r.dopplerStrength));
    set('bloom', r.bloomIntensity, r.bloomIntensity.toFixed(2));
    set('nebula', r.nebulaBrightness, r.nebulaBrightness.toFixed(2));
    set('stars', r.starBrightness, r.starBrightness.toFixed(2));
    set('fov', r.fov, `${Math.round(r.fov)}°`);
    (this.q('#ctl-pw') as HTMLInputElement).checked = c.usePaczynskiWiita;
    (this.q('#ctl-tidal') as HTMLInputElement).checked = c.enableTidalDisruption;
    (this.q('#ctl-drs') as HTMLInputElement).checked = r.drsEnabled;
    set('visc', c.viscosityAlpha, c.viscosityAlpha.toFixed(2));
    set('timescale', c.timeScale, `${c.timeScale.toFixed(2)}×`);
    (this.q('#ctl-feed') as HTMLInputElement).checked = c.enableAccretionFeed;
    (this.q('#ctl-gw') as HTMLInputElement).checked = c.enableGravitationalWaves;
  }

  updateTelemetry(fps: number): void {
    const metrics = this.engine.computeMetrics();
    this.elFps.textContent = `${Math.round(fps)}`;
    this.elFps.className = `metric-value ${fps >= 50 ? 'good' : fps >= 30 ? 'warn' : ''}`;
    this.elDrs.textContent = `${Math.round(this.renderer.drsScale * 100)}%`;
    this.elParticles.textContent = metrics.activeParticles.toLocaleString('uk-UA');
    const hole = this.selectedBody?.active && this.selectedBody.kind === 'black_hole'
      ? this.selectedBody : this.engine.bodies.find((b) => b.active && b.kind === 'black_hole');
    this.elMass.parentElement!.style.display = hole ? '' : 'none';
    this.elMass.textContent = hole ? `${hole.mass.toFixed(4)} · ${hole.absorbedCount}` : '';
    this.elDrift.textContent = metrics.initialEnergy ? metrics.relativeEnergyDrift.toExponential(2) : '—';
    this.elDrift.className = 'metric-value';
    this.elModel.textContent = !hole ? 'Самогравітація'
      : this.engine.config.usePaczynskiWiita ? 'Пачинський–Віїта' : 'Ньютон';
    this.elDistance.textContent = `${this.renderer.camera.position.length().toFixed(1)} / ${SCENE_RADIUS}`;
    this.q('#val-mass').textContent = (this.selectedBody ?? hole)?.mass.toFixed(4) ?? '—';

    if (this.openSheet === 'settings' && !this.q('[data-audio]').hidden) this.syncAudioControls();
    if (this.fileAudio.isPlaying()) {
      this.elAudioSeek.value = String(this.fileAudio.getProgress());
    }

    if (this.selectedBody && this.selectedBody.active) {
      const b = this.selectedBody;
      const speed = Math.hypot(b.velX, b.velY, b.velZ);
      this.elInspectorBody.innerHTML = `
        <div class="inspector-kv"><span>Маса</span><strong>${b.mass.toFixed(4)}</strong></div>
        <div class="inspector-kv"><span>${b.kind === 'black_hole' ? 'Радіус Rₛ' : 'Радіус'}</span><strong>${b.radius.toFixed(3)}</strong></div>
        <div class="inspector-kv"><span>Положення</span><strong>${b.posX.toFixed(1)}, ${b.posY.toFixed(1)}, ${b.posZ.toFixed(1)}</strong></div>
        <div class="inspector-kv"><span>Швидкість</span><strong>${speed.toFixed(3)} (v/c=${(speed / this.engine.config.c).toFixed(2)})</strong></div>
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
        timeScale: this.engine.config.timeScale,
      },
      render: { ...this.renderer.settings },
    };
  }

  private applyPresetPayload(payload: UserPresetPayload): void {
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
    try {
      const text = await file.text();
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
    this.permissionEvents.abort();
    this.root.innerHTML = '';
  }
}
