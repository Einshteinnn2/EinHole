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
  onAudioSourceChange: (source: 'none' | 'file' | 'mic') => Promise<void>;
}

const ICONS = {
  play: '<svg viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>',
  step: '<svg viewBox="0 0 24 24"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg>',
  reset: '<svg viewBox="0 0 24 24"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>',
  sliders: '<svg viewBox="0 0 24 24"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
};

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
  private isAdvanced = false;
  private hudHidden = false;
  private panelCollapsed = false;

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

    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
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
      <button class="hud-reveal-pill" id="btn-reveal-hud" title="Показать интерфейс (H)">
        ${ICONS.eye} HUD (H)
      </button>

      <header class="hud-topbar">
        <div class="glass-bar">
          <div class="brand-mark">EIN<span>HOLE</span></div>
          <div class="telemetry-grid">
            <div class="metric-item" title="Частота кадров рендера">
              <span class="metric-label">FPS</span>
              <span class="metric-value" id="tel-fps">60</span>
            </div>
            <div class="metric-item" title="Dynamic Resolution Scaling для Pass 1 (реймарчинг)">
              <span class="metric-label">DRS</span>
              <span class="metric-value" id="tel-drs">100%</span>
            </div>
            <div class="metric-item" title="Активні частинки газу та припливні потоки">
              <span class="metric-label">Газ</span>
              <span class="metric-value" id="tel-particles">${DEFAULT_PARTICLE_COUNT.toLocaleString('uk-UA')}</span>
            </div>
            <div class="metric-item" title="Відносна зміна енергії масивних тіл без газу. Під час обміну масою енергія тіл змінюється.">
              <span class="metric-label">|ΔE/E₀| тіл</span>
              <span class="metric-value good" id="tel-drift">0.00e+0</span>
            </div>
            <div class="metric-item" title="Тяжіння газу й тіл у поточній сцені">
              <span class="metric-label">Модель</span>
              <span class="metric-value" id="tel-model">—</span>
            </div>
            <div class="metric-item" title="Маса чорної діри та кількість поглинутих частинок">
              <span class="metric-label">Маса ЧД · захоплено</span>
              <span class="metric-value" id="tel-mass">—</span>
            </div>
            <div class="metric-item" title="Відстань камери від центра сцени. Радіус сцени дорівнює 500 початковим радіусам Шварцшильда в Gargantua Lab.">
              <span class="metric-label">Камера · межа</span>
              <span class="metric-value" id="tel-distance">—</span>
            </div>
          </div>
        </div>

        <div class="glass-bar">
          <button class="btn icon-only" id="btn-pause" title="Пауза / Продолжить (Space)">${ICONS.pause}</button>
          <button class="btn icon-only" id="btn-step" title="Один фиксированный шаг интегратора">${ICONS.step}</button>
          <button class="btn icon-only" id="btn-reset" title="Перезапустить текущую сцену">${ICONS.reset}</button>
          <div style="display:flex;align-items:center;gap:6px;width:110px;" title="Масштаб времени симуляции (0.05x – 10x)">
            <input type="range" id="ctl-timescale" min="0.05" max="10" step="0.05" value="${p.timeScale}" />
            <span class="control-val" id="val-timescale">${p.timeScale.toFixed(2)}x</span>
          </div>
          <button class="btn icon-only" id="btn-toggle-panel" title="Свернуть/развернуть панель настроек">${ICONS.sliders}</button>
          <button class="btn icon-only" id="btn-hide-hud" title="Скрыть HUD (H)">${ICONS.eye}</button>
        </div>
      </header>

      <aside class="hud-panel" id="settings-panel">
        <div class="panel-header">
          <div class="mode-tabs">
            <button class="mode-tab active" data-panel-mode="basic">Базовый</button>
            <button class="mode-tab" data-panel-mode="advanced">Расширенный</button>
          </div>
          <span style="font-size:11px;color:var(--text-muted)">WebGL2 MRT</span>
        </div>

        <div class="panel-body">
          <div class="control-group">
            <div class="section-title" id="gas-title">Чорна діра й диск</div>

            <div class="control-row" title="Маса вибраного тіла або головної чорної діри">
              <div class="control-row-head"><span id="mass-label">Маса чорної діри</span><span class="control-val" id="val-mass">25.0</span></div>
              <input type="range" id="ctl-mass" min="5" max="60" step="0.5" value="25" />
            </div>

            <div class="control-row" title="Визуальный масштаб радиуса горизонта событий R_s в реймарчере">
              <div class="control-row-head"><span>Масштаб горизонта R_s</span><span class="control-val" id="val-horizon">${r.horizonScale.toFixed(2)}x</span></div>
              <input type="range" id="ctl-horizon" min="0.5" max="2.0" step="0.05" value="${r.horizonScale}" />
            </div>

            <div class="control-row" title="Оптическая плотность объёмного аккреционного диска">
              <div class="control-row-head"><span>Плотность диска</span><span class="control-val" id="val-density">${r.diskDensity.toFixed(2)}</span></div>
              <input type="range" id="ctl-density" min="0.2" max="2.5" step="0.05" value="${r.diskDensity}" />
            </div>

            <div class="control-row" title="Кількість частинок газу на початку сцени">
              <div class="control-row-head"><span>Частинки газу</span><span class="control-val" id="val-pcount">${DEFAULT_PARTICLE_COUNT.toLocaleString('uk-UA')}</span></div>
              <input type="range" id="ctl-pcount" min="2000" max="${MAX_PARTICLES}" step="1000" value="${DEFAULT_PARTICLE_COUNT}" />
            </div>

            <div class="control-row" title="Вертикальная толщина аккреционного диска">
              <div class="control-row-head"><span>Толщина диска</span><span class="control-val" id="val-thick">${r.diskThickness.toFixed(2)}</span></div>
              <input type="range" id="ctl-thick" min="0.3" max="2.5" step="0.05" value="${r.diskThickness}" />
            </div>

            <div class="control-row" title="Базовая температура плазмы (влияет на спектр чёрного тела)">
              <div class="control-row-head"><span>Температура диска</span><span class="control-val" id="val-temp">${Math.round(r.diskTemperature * 100)}%</span></div>
              <input type="range" id="ctl-temp" min="0.5" max="2.0" step="0.05" value="${r.diskTemperature}" />
            </div>

            <div class="control-row" title="Сила релятивистского доплеровского усиления (I ~ g^3.65) и гравитационного красного смещения">
              <div class="control-row-head"><span>Релятивистский Доплер</span><span class="control-val" id="val-doppler">${Math.round(r.dopplerStrength * 100)}%</span></div>
              <input type="range" id="ctl-doppler" min="0" max="1" step="0.02" value="${r.dopplerStrength}" />
            </div>

            <div class="control-row" title="Интенсивность многоуровневого HDR Dual-Kawase Bloom">
              <div class="control-row-head"><span>HDR Bloom</span><span class="control-val" id="val-bloom">${r.bloomIntensity.toFixed(2)}</span></div>
              <input type="range" id="ctl-bloom" min="0" max="1.5" step="0.02" value="${r.bloomIntensity}" />
            </div>
          </div>

          <div class="control-group" data-advanced-only="true" style="display:none;">
            <div class="section-title">Физическая модель</div>
            <div class="model-note">
              Газ і масивні тіла притягуються взаємно. Біля чорної діри можна змінити закон тяжіння для газу. Радіус сцени — ${SCENE_RADIUS} одиниць. Під час зіткнення з межею тіло або частинка відбивається без зміни модуля швидкості в напрямку випадкової точки в центральній чверті радіуса. Для однакових стартових умов послідовність напрямків відтворюється.
            </div>

            <label class="toggle-row" title="Переключает потенциал Пачинского–Вииты a = -GM/(r-Rs)² в ближней зоне ЧД">
              <span>Потенциал Пачинского–Вииты</span>
              <input type="checkbox" id="ctl-pw" ${p.usePaczynskiWiita ? 'checked' : ''} />
            </label>

            <label class="toggle-row" title="Після захоплення додавати новий газ із зовнішнього джерела">
              <span>Зовнішнє живлення диска</span>
              <input type="checkbox" id="ctl-feed" ${p.enableAccretionFeed ? 'checked' : ''} />
            </label>

            <label class="toggle-row" title="Приливное разрушение звёзд при входе внутрь предела Роша">
              <span>Приливное разрушение</span>
              <input type="checkbox" id="ctl-tidal" ${p.enableTidalDisruption ? 'checked' : ''} />
            </label>

            <div class="control-row" title="Гравитационная постоянная G в единицах симуляции">
              <div class="control-row-head"><span>Константа G</span><span class="control-val" id="val-g">${p.G.toFixed(2)}</span></div>
              <input type="range" id="ctl-g" min="0.2" max="3.0" step="0.05" value="${p.G}" />
            </div>
          </div>

          <div class="control-group" data-advanced-only="true" style="display:none;">
            <div class="section-title">Оптика, космос и камера</div>

            <div class="control-row" title="Яркость процедурной галактической пыли и туманности">
              <div class="control-row-head"><span>Яркость туманности</span><span class="control-val" id="val-nebula">${r.nebulaBrightness.toFixed(2)}</span></div>
              <input type="range" id="ctl-nebula" min="0" max="2.5" step="0.05" value="${r.nebulaBrightness}" />
            </div>

            <div class="control-row" title="Яркость точечного звёздного поля, искажаемого линзированием">
              <div class="control-row-head"><span>Яркость звёзд</span><span class="control-val" id="val-stars">${r.starBrightness.toFixed(2)}</span></div>
              <input type="range" id="ctl-stars" min="0" max="2.5" step="0.05" value="${r.starBrightness}" />
            </div>

            <div class="control-row" title="Вертикальный угол обзора камеры (градусы)">
              <div class="control-row-head"><span>FOV камеры</span><span class="control-val" id="val-fov">${r.fov}°</span></div>
              <input type="range" id="ctl-fov" min="30" max="90" step="1" value="${r.fov}" />
            </div>

            <div class="control-row" title="Скорость свободного полёта камеры (WASD + QE)">
              <div class="control-row-head"><span>Скорость камеры</span><span class="control-val" id="val-camspeed">${this.cameraCtrl.moveSpeed.toFixed(0)}</span></div>
              <input type="range" id="ctl-camspeed" min="2" max="120" step="1" value="${this.cameraCtrl.moveSpeed}" />
            </div>

            <label class="toggle-row" title="Автоматическое масштабирование разрешения Pass 1 (0.5x–1.0x) для удержания 60 FPS">
              <span>Dynamic Resolution (DRS)</span>
              <input type="checkbox" id="ctl-drs" ${r.drsEnabled ? 'checked' : ''} />
            </label>
          </div>

          <div class="control-group">
            <div class="section-title">Аудио-модуляция (изолировано)</div>
            <div class="control-row" title="0% = режим чистой физики; >0% модулирует свечение короны, турбулентность диска и bloom">
              <div class="control-row-head"><span>Сила аудио-реакции</span><span class="control-val" id="val-audio-react">0%</span></div>
              <input type="range" id="ctl-audio-react" min="0" max="1" step="0.02" value="0" />
            </div>
            <div class="row-inline">
              <label class="btn" style="cursor:pointer;" title="Загрузить локальный аудиофайл (MP3/WAV/OGG)">
                Файл
                <input type="file" id="ctl-audio-file" accept="audio/*" style="display:none;" />
              </label>
              <button class="btn" id="btn-audio-play" title="Воспроизвести / Пауза файла">Play</button>
              <button class="btn" id="btn-audio-mic" title="Подключить микрофон (без падения при отказе)">Микрофон</button>
              <button class="btn" id="btn-audio-stop" title="Отключить аудиоисточник">Стоп</button>
            </div>
            <input type="range" id="ctl-audio-seek" min="0" max="1" step="0.005" value="0" title="Перемотка локального аудиофайла" />
            <div class="audio-status" id="audio-status">Режим чистой физики (аудио = 0)</div>
          </div>

          <div class="control-group" data-advanced-only="true" style="display:none;">
            <div class="section-title">Пресеты (localStorage / JSON)</div>
            <select class="ui-select" id="preset-select">
              <option value="">— Сохранённые пресеты —</option>
            </select>
            <div class="row-inline">
              <button class="btn" id="btn-preset-save">Сохранить</button>
              <button class="btn" id="btn-preset-load">Загрузить</button>
            </div>
            <div class="row-inline">
              <button class="btn" id="btn-preset-export">Экспорт JSON</button>
              <label class="btn" style="cursor:pointer;">
                Импорт JSON
                <input type="file" id="ctl-preset-import" accept=".json,application/json" style="display:none;" />
              </label>
            </div>
          </div>
        </div>
      </aside>

      <section class="hud-inspector" id="body-inspector">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong id="insp-title">Инспектор тела</strong>
          <button class="btn" id="btn-insp-close" style="padding:2px 6px;">×</button>
        </div>
        <div id="insp-content"></div>
        <div class="row-inline" style="margin-top:4px;">
          <button class="btn" id="btn-insp-bary">Барицентр</button>
        </div>
      </section>

      <footer class="hud-bottom-dock">
        <div class="glass-bar" title="Аналитически сбалансированные стартовые сцены">
          ${SCENE_PRESETS.map(
            (s) =>
              `<button class="btn ${s.id === 'gargantua' ? 'active' : ''}" data-scene="${s.id}" title="${s.subtitle}">${s.title}</button>`
          ).join('')}
        </div>

        <div class="glass-bar" title="Режимы камеры">
          <button class="btn active" data-cam="orbit" title="Орбитальная камера (ЛКМ вращение, ПКМ сдвиг, колесо зум)">Орбита</button>
          <button class="btn" data-cam="free" title="Вільний політ · WASD та Q/E · Shift прискорює вчетверо">Полёт</button>
          <button class="btn" data-cam="static" title="Фиксированная точка с прицелом на объект">Статика</button>
          <button class="btn" data-cam="cinematic" title="Автопилот с пролётом над экватором для линзирования">Автопилот</button>
        </div>

        <div class="glass-bar" id="tool-bar">
          <button class="btn active" data-tool="inspect" title="Клик по телу — фокус камеры и инспектор">Выбор</button>
          <button class="btn" data-tool="spawn" title="Клик + перетаскивание в плоскости — создать тело с превью траектории">Создать</button>
          <button class="btn" data-tool="impulse" title="Локальный импульс по частицам в радиусе курсора">Импульс</button>
          <select class="ui-select" id="ctl-tool-sub" style="width:118px;display:none;"></select>
        </div>
      </footer>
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
    // HUD visibility & panel collapse
    this.q('#btn-hide-hud').addEventListener('click', () => this.toggleHud());
    this.q('#btn-reveal-hud').addEventListener('click', () => this.toggleHud());
    this.q('#btn-toggle-panel').addEventListener('click', () => {
      this.panelCollapsed = !this.panelCollapsed;
      this.q('#settings-panel').classList.toggle('collapsed', this.panelCollapsed);
    });

    // Basic / Advanced panel tabs
    this.root.querySelectorAll<HTMLButtonElement>('[data-panel-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.isAdvanced = btn.dataset.panelMode === 'advanced';
        this.root.querySelectorAll('[data-panel-mode]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.root.querySelectorAll<HTMLElement>('[data-advanced-only]').forEach((el) => {
          el.style.display = this.isAdvanced ? 'flex' : 'none';
        });
      });
    });

    // Time controls
    this.elPauseBtn.addEventListener('click', () => this.setPaused(this.cb.onTogglePause()));
    this.q('#btn-step').addEventListener('click', () => this.cb.onStepForward());
    this.q('#btn-reset').addEventListener('click', () => this.cb.onResetScene());

    const bindRange = (id: string, valId: string, format: (v: number) => string, apply: (v: number) => void) => {
      const inp = this.q(id) as HTMLInputElement;
      const valEl = this.q(valId);
      inp.addEventListener('input', () => {
        const v = parseFloat(inp.value);
        valEl.textContent = format(v);
        apply(v);
      });
    };

    bindRange('#ctl-timescale', '#val-timescale', (v) => `${v.toFixed(2)}x`, (v) => {
      this.engine.config.timeScale = v;
    });
    bindRange('#ctl-mass', '#val-mass', (v) => v.toFixed(4), (v) => {
      const target = this.selectedBody?.active ? this.selectedBody
        : this.engine.bodies.find((b) => b.active && b.kind === 'black_hole');
      if (target) {
        target.mass = v;
        this.engine.syncBlackHoleRadii();
      }
    });
    bindRange('#ctl-horizon', '#val-horizon', (v) => `${v.toFixed(2)}x`, (v) => {
      this.renderer.settings.horizonScale = v;
    });
    bindRange('#ctl-density', '#val-density', (v) => v.toFixed(2), (v) => {
      this.renderer.settings.diskDensity = v;
    });
    bindRange('#ctl-pcount', '#val-pcount', (v) => Math.round(v).toLocaleString('ru-RU'), (v) => {
      this.cb.onParticleCountChange(Math.round(v));
    });
    bindRange('#ctl-thick', '#val-thick', (v) => v.toFixed(2), (v) => {
      this.renderer.settings.diskThickness = v;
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
        this.elAudioStatus.textContent = 'Режим чистой физики (аудио = 0)';
      }
    });

    // Recompute accelerations before the next half-kick, including manual
    // stepping from pause. Only do the full solve on committed slider edits.
    for (const id of ['#ctl-mass', '#ctl-g']) {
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
    (this.q('#ctl-drs') as HTMLInputElement).addEventListener('change', (e) => {
      this.renderer.settings.drsEnabled = (e.target as HTMLInputElement).checked;
    });

    // Scene buttons
    this.root.querySelectorAll<HTMLButtonElement>('[data-scene]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.scene as ScenePresetId;
        this.activeSceneId = id;
        this.root.querySelectorAll('[data-scene]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.cb.onSelectScene(id);
      });
    });

    // Camera mode buttons
    this.root.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.cam as CameraMode;
        this.root.querySelectorAll('[data-cam]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.cameraCtrl.setMode(mode);
      });
    });

    // Interaction tool buttons
    const subSelect = this.q('#ctl-tool-sub') as HTMLSelectElement;
    this.root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tool = btn.dataset.tool as InteractionTool;
        this.root.querySelectorAll('[data-tool]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.interactCtrl.setTool(tool);

        if (tool === 'spawn') {
          subSelect.style.display = 'block';
          subSelect.innerHTML = `
            <option value="star">Звезда (M=1.5)</option>
            <option value="black_hole">Чёрная дыра (M=12)</option>
            <option value="planet">Планета (M=0.15)</option>
          `;
          subSelect.value = this.interactCtrl.spawnConfig.kind;
        } else if (tool === 'impulse') {
          subSelect.style.display = 'block';
          subSelect.innerHTML = `
            <option value="swirl">Закрутить</option>
            <option value="attract">Притянуть</option>
            <option value="repel">Оттолкнуть</option>
          `;
          subSelect.value = this.interactCtrl.impulseConfig.mode;
        } else {
          subSelect.style.display = 'none';
        }
      });
    });

    subSelect.addEventListener('change', () => {
      if (this.interactCtrl.tool === 'spawn') {
        const kind = subSelect.value as BodyKind;
        this.interactCtrl.spawnConfig.kind = kind;
        this.interactCtrl.spawnConfig.mass = kind === 'black_hole' ? 12.0 : kind === 'star' ? 1.5 : 0.15;
      } else if (this.interactCtrl.tool === 'impulse') {
        this.interactCtrl.impulseConfig.mode = subSelect.value as ImpulseMode;
      }
    });

    // Inspector
    this.q('#btn-insp-close').addEventListener('click', () => this.setSelectedBody(null));
    this.q('#btn-insp-bary').addEventListener('click', () => {
      this.setSelectedBody(null);
      this.cb.onFocusBarycenter();
    });

    // Audio controls
    (this.q('#ctl-audio-file') as HTMLInputElement).addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      this.fileAudio.loadFile(file);
      if (this.audioConfig.reactivity <= 0.01) {
        this.audioConfig.reactivity = 0.65;
        (this.q('#ctl-audio-react') as HTMLInputElement).value = '0.65';
        this.q('#val-audio-react').textContent = '65%';
      }
      await this.cb.onAudioSourceChange('file');
      this.elAudioStatus.textContent = `Файл: ${file.name}`;
    });

    this.q('#btn-audio-play').addEventListener('click', async () => {
      if (this.fileAudio.isPlaying()) {
        this.fileAudio.stop();
        this.elAudioStatus.textContent = 'Файл на паузе';
      } else if (this.fileAudio.fileName) {
        await this.cb.onAudioSourceChange('file');
        this.elAudioStatus.textContent = `Играет: ${this.fileAudio.fileName}`;
      } else {
        this.elAudioStatus.textContent = 'Сначала выберите аудиофайл';
      }
    });

    this.q('#btn-audio-mic').addEventListener('click', async () => {
      if (this.audioConfig.reactivity <= 0.01) {
        this.audioConfig.reactivity = 0.65;
        (this.q('#ctl-audio-react') as HTMLInputElement).value = '0.65';
        this.q('#val-audio-react').textContent = '65%';
      }
      await this.cb.onAudioSourceChange('mic');
      this.elAudioStatus.textContent = this.micAudio.lastError ?? 'Микрофон активен';
    });

    this.q('#btn-audio-stop').addEventListener('click', async () => {
      await this.cb.onAudioSourceChange('none');
      this.elAudioStatus.textContent = 'Аудио остановлено';
    });

    this.elAudioSeek.addEventListener('input', () => {
      this.fileAudio.seek(parseFloat(this.elAudioSeek.value));
    });

    // Presets (localStorage + JSON export/import)
    this.q('#btn-preset-save').addEventListener('click', () => this.saveCurrentPreset());
    this.q('#btn-preset-load').addEventListener('click', () => this.loadSelectedPreset());
    this.q('#btn-preset-export').addEventListener('click', () => this.exportJson());
    (this.q('#ctl-preset-import') as HTMLInputElement).addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) void this.importJson(file);
    });
  }

  toggleHud(): void {
    this.hudHidden = !this.hudHidden;
    this.root.classList.toggle('hud-hidden', this.hudHidden);
  }

  setPaused(paused: boolean): void {
    this.elPauseBtn.innerHTML = paused ? ICONS.play : ICONS.pause;
  }

  setSelectedBody(body: MassiveBody | null): void {
    this.selectedBody = body;
    this.elInspector.classList.toggle('visible', body !== null);
    if (body) {
      this.q('#insp-title').textContent = `${body.name} (${body.kind})`;
    }
    this.syncMatterControls();
  }

  private syncMatterControls(): void {
    const hole = this.engine.bodies.find((b) => b.active && b.kind === 'black_hole');
    const body = this.selectedBody?.active ? this.selectedBody : hole;
    const mass = this.q('#ctl-mass') as HTMLInputElement;
    const stellar = body && body.kind !== 'black_hole';
    this.q('#mass-label').textContent = stellar ? 'Маса вибраного тіла' : 'Маса чорної діри';
    mass.min = stellar ? '0.01' : '5';
    mass.step = stellar ? '0.01' : '0.5';
    mass.value = String(body?.mass ?? 5);
    this.q('#val-mass').textContent = body?.mass.toFixed(4) ?? '—';
    mass.closest<HTMLElement>('.control-row')!.style.display = body ? '' : 'none';
    this.q('#gas-title').textContent = hole ? 'Чорна діра й диск' : 'Самогравітація газу';
    for (const id of ['horizon', 'density', 'thick', 'temp', 'doppler', 'feed', 'tidal', 'pw']) {
      this.q('#ctl-' + id).closest<HTMLElement>('.control-row, .toggle-row')!.style.display = hole ? '' : 'none';
    }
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

    if (this.fileAudio.isPlaying()) {
      this.elAudioSeek.value = String(this.fileAudio.getProgress());
    }

    if (this.selectedBody && this.selectedBody.active) {
      const b = this.selectedBody;
      const speed = Math.hypot(b.velX, b.velY, b.velZ);
      this.elInspectorBody.innerHTML = `
        <div class="inspector-kv"><span>Маса</span><strong>${b.mass.toFixed(4)}</strong></div>
        <div class="inspector-kv"><span>${b.kind === 'black_hole' ? 'Радиус R_s:' : 'Радиус:'}</span><strong>${b.radius.toFixed(3)}</strong></div>
        <div class="inspector-kv"><span>Позиция:</span><strong>${b.posX.toFixed(1)}, ${b.posY.toFixed(1)}, ${b.posZ.toFixed(1)}</strong></div>
        <div class="inspector-kv"><span>Скорость |v|:</span><strong>${speed.toFixed(3)} (v/c=${(speed / this.engine.config.c).toFixed(2)})</strong></div>
        ${b.kind === 'black_hole' ? `<div class="inspector-kv"><span>Поглощено:</span><strong>${b.absorbedCount}</strong></div>` : ''}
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
    this.elPresetSelect.innerHTML =
      '<option value="">— Сохранённые пресеты —</option>' +
      names.map((n) => `<option value="${n}">${n}</option>`).join('');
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
        timeScale: this.engine.config.timeScale,
      },
      render: { ...this.renderer.settings },
    };
  }

  private applyPresetPayload(payload: UserPresetPayload): void {
    Object.assign(this.engine.config, payload.physics);
    Object.assign(this.renderer.settings, payload.render);
    this.activeSceneId = payload.sceneId;
    this.cb.onSelectScene(payload.sceneId);
    this.cb.onParticleCountChange(payload.particleCount);
  }

  private saveCurrentPreset(): void {
    const name = `Preset ${new Date().toLocaleTimeString('ru-RU')}`;
    const all = this.getStoredPresets();
    all[name] = this.buildPresetPayload(name);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
      this.refreshPresetList();
      this.elPresetSelect.value = name;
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
    this.root.innerHTML = '';
  }
}
