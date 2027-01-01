import type { PhysicsEngine } from '../physics/engine.ts';
import { DEFAULT_PARTICLE_COUNT, MAX_PARTICLES, SCENE_RADIUS, type BodyKind } from '../physics/types.ts';
import type { RelativisticRenderer } from '../render/pipeline.ts';
import { SCENE_PRESETS, type ScenePresetId } from '../scenes/presets.ts';
import type { CameraMode } from '../controls/cameraController.ts';
import { DEFAULT_VOLUME, TRACKS } from '../audio/tracks.ts';

export const ICONS = {
  soundOn: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4Z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/></svg>',
  soundOff: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4Z"/><path d="m16 9.5 5 5m0-5-5 5"/></svg>',
  speed: '<svg viewBox="0 0 24 24"><path d="M4.5 17a9 9 0 1 1 15 0"/><path d="M12 14l4-4"/></svg>',
  tracks: '<svg viewBox="0 0 24 24"><path d="M4 6h11M4 11h8M4 16h5"/><path d="M19 16.5V8l2.5 1.5"/><circle cx="16.6" cy="16.5" r="2.4"/></svg>',
  pulse: '<svg viewBox="0 0 24 24"><path d="M3 12h4l3-7 4 14 3-7h4"/></svg>',
  brand: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6"/><ellipse cx="12" cy="12" rx="11" ry="3.4" transform="rotate(-30 12 12)"/></svg>',
  play: '<svg viewBox="0 0 24 24"><polygon points="8,5 19,12 8,19"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="7" y="5" width="3" height="14" rx="1"/><rect x="14" y="5" width="3" height="14" rx="1"/></svg>',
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
export const BODIES = {
  black_hole: { label: 'Чорна діра', mass: 12, icon: ICONS.brand },
  star: { label: 'Зоря', mass: 1.5, icon: ICONS.star },
  planet: { label: 'Планета', mass: 0.15, icon: ICONS.planet },
} satisfies Record<BodyKind, { label: string; mass: number; icon: string }>;
const SCENE_NOTES: Record<ScenePresetId, string> = {
  gargantua: 'Чорна діра з акреційним диском і близькою зорею',
  binary: 'Дві чорні діри зі спільним диском',
  tidal_collision: 'Зближення скупчень і припливні хвости',
  cloud: 'Стиснення холодної газової хмари під дією власної гравітації',
  algol: 'Тісна пара зірок: легка віддає газ важкій',
  merger: 'Дві чорні діри перед злиттям',
};
const CAMERAS: Record<CameraMode, string> = {
  orbit: 'Орбіта',
  free: 'Вільний політ',
  static: 'Нерухома',
  cinematic: 'Автопілот',
};
export type Sheet = 'scenes' | 'camera' | 'create' | 'settings' | 'telemetry' | 'menu' | 'tracks';

function sheetHeader(id: Sheet, title: string): string {
  return `<div class="sheet-header"><h2 id="title-${id}">${title}</h2>
    <button class="btn icon-only" type="button" data-close-sheet aria-label="Закрити">${ICONS.close}</button>
  </div>`;
}

/** The HUD's whole DOM, filled with the values the scene starts with. */
export function hudMarkup(r: RelativisticRenderer['settings'], p: PhysicsEngine['config'], cameraSpeed: number): string {
  return `
      <button class="btn icon-only hud-reveal-pill" id="btn-reveal-hud" aria-label="Показати інтерфейс" title="Показати інтерфейс (H)">${ICONS.eye}</button>
      <header class="hud-topbar">
        <div class="hud-actions">
          <div class="hud-box hud-audio" role="group" aria-label="Звук">
          <div class="sound" data-sound>
            <button class="btn icon-only" type="button" id="btn-music" aria-controls="sound-box"></button>
            <div class="sound-box" id="sound-box" role="group" aria-label="Гучність">
              <input type="range" id="ctl-volume" aria-label="Гучність" min="0" max="1" step="0.01" value="${DEFAULT_VOLUME}" />
              <span class="control-val" id="val-volume">${Math.round(DEFAULT_VOLUME * 100)}%</span>
            </div>
          </div>
          <button class="btn icon-only" type="button" data-sound data-open="tracks" aria-controls="sheet-tracks" aria-label="Треки" title="Треки">${ICONS.tracks}</button>
          <div class="sound-glow" id="sound-glow" aria-hidden="true"><i></i></div>
          </div>
          <div class="hud-box">
          <button class="btn icon-only" type="button" data-open="menu" aria-controls="sheet-menu" aria-label="Меню" title="Меню">${ICONS.more}</button>
          </div>
        </div>
      </header>
      <section class="hud-sheet sheet-top" id="sheet-tracks" data-sheet="tracks" data-sound aria-label="Треки" hidden>
        <div class="sheet-header seek">
          <span class="control-val" id="seek-now">0:00</span>
          <input type="range" id="ctl-seek" aria-label="Позиція в треку" min="0" max="1" step="1" value="0" disabled />
          <span class="control-val" id="seek-total">0:00</span>
          <button class="btn icon-only" type="button" data-close-sheet aria-label="Закрити">${ICONS.close}</button>
        </div>
        <p class="note" id="audio-status" role="status" hidden></p>
        <div class="sheet-body">
          ${TRACKS.map((t, i) => `<button class="btn choice" type="button" data-track="${i}" aria-pressed="false">${t.title}</button>`).join('')}
        </div>
      </section>
      <section class="hud-sheet sheet-top" id="sheet-telemetry" data-sheet="telemetry" aria-labelledby="title-telemetry" hidden>
        ${sheetHeader('telemetry', 'Телеметрія')}
        <dl class="telemetry-grid">
          <div class="metric-item"><dt>Кадрів за секунду</dt><dd><span class="metric-value" id="tel-fps">—</span></dd></div>
          <div class="metric-item"><dt>Масштаб рендерингу</dt><dd id="tel-drs">—</dd></div>
          <div class="metric-item"><dt>Частинки газу</dt><dd id="tel-particles">—</dd></div>
          <div class="metric-item" title="Відносна зміна енергії тіл без газу"><dt>|ΔE/E₀| тіл</dt><dd id="tel-drift">—</dd></div>
          <div class="metric-item"><dt>Модель тяжіння</dt><dd id="tel-model">—</dd></div>
          <div class="metric-item"><dt>Маса ЧД · захоплено</dt><dd id="tel-mass">—</dd></div>
          <div class="metric-item"><dt>Відстань · межа</dt><dd id="tel-distance">—</dd></div>
        </dl>
      </section>
      <section class="hud-sheet sheet-top" id="sheet-menu" data-sheet="menu" aria-labelledby="title-menu" hidden>
        ${sheetHeader('menu', 'Меню')}
        <div class="sheet-body">
          <button class="btn choice" id="btn-hide-hud" title="Приховати інтерфейс (H)">${ICONS.eye} Приховати інтерфейс</button>
          <button class="btn choice" type="button" data-open="telemetry" aria-controls="sheet-telemetry">${ICONS.pulse} Телеметрія</button>
        </div>
      </section>
      <aside class="hud-sheet settings-sheet" id="settings-panel" data-sheet="settings" aria-labelledby="title-settings" hidden>
        ${sheetHeader('settings', 'Налаштування')}
        <div class="mode-tabs" role="group" aria-label="Рівень налаштувань">
          <button class="mode-tab active" data-panel-mode="basic" aria-pressed="true">Основні</button>
          <button class="mode-tab" data-panel-mode="advanced" aria-pressed="false">Розширені</button>
        </div>
        <div class="panel-body">
          <div class="control-group" data-basic>
            <div class="section-title" id="gas-title">Чорна діра й диск</div>
            <div class="control-row" title="Маса задає тяжіння та горизонт Rₛ = 2GM/c²">
              <div class="control-row-head"><span id="mass-label">Маса чорної діри</span><span class="readout"><span class="control-val" id="val-mass">25.0</span> <i>од.</i></span></div>
              <input type="range" id="ctl-mass" min="5" max="60" step="0.5" value="25" />
            </div>
            <div class="control-row" title="Скільки частинок газу й уламків рахувати; сцена не перезапускається">
              <div class="control-row-head"><span>Мікрообʼєкти</span><span class="readout"><span class="control-val" id="val-pcount">${DEFAULT_PARTICLE_COUNT.toLocaleString('uk-UA')}</span> <i>шт.</i></span></div>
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
            <label class="toggle-row" title="Припливна сила рве зорі й планети на газ (плазму)">
              <span>Розрив тіл на плазму</span>
              <input type="checkbox" id="ctl-tidal" ${p.enableTidalDisruption ? 'checked' : ''} />
            </label>
          </div>

          <div class="control-group" data-advanced-only hidden>
            <div class="section-title">Фізична модель</div>
            <div class="note">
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
              <div class="control-row-head"><span>HDR-світіння</span><span class="control-val" id="val-bloom">${r.glareShare.toFixed(2)}</span></div>
              <input type="range" id="ctl-bloom" min="0" max="0.5" step="0.01" value="${r.glareShare}" />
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
              <div class="control-row-head"><span>Швидкість камери</span><span class="readout"><span class="control-val" id="val-camspeed">${cameraSpeed.toFixed(0)}</span> <i>од./с</i></span></div>
              <input type="range" id="ctl-camspeed" min="2" max="120" step="1" value="${cameraSpeed}" />
            </div>

            <label class="toggle-row" title="Автоматична зміна роздільності для підтримання 60 FPS">
              <span>Динамічна роздільність</span>
              <input type="checkbox" id="ctl-drs" ${r.drsEnabled ? 'checked' : ''} />
            </label>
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
          <button class="btn choice" type="button" id="btn-defaults">Скинути налаштування</button>
        </div>
      </aside>

      <section class="hud-inspector hud-sheet" id="body-inspector" aria-labelledby="insp-title" hidden>
        <div class="sheet-header">
          <h2 id="insp-title">Вибране тіло</h2>
          <button class="btn icon-only" id="btn-insp-close" aria-label="Закрити огляд тіла">${ICONS.close}</button>
        </div>
        <div class="sheet-body">
          <div id="insp-content"></div>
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
          <button class="btn choice" id="btn-reset">${ICONS.reset} Перезапустити сцену</button>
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
          <button class="btn choice" id="btn-focus-hole">${ICONS.camera} До чорної діри №1</button>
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
        <button class="btn icon-only" type="button" id="btn-pause">${ICONS.pause}</button>
        <span class="time-mark" aria-hidden="true">${ICONS.speed}</span>
        <span class="time-scale"><input type="range" id="ctl-timescale" aria-label="Швидкість часу" title="Швидкість часу" min="0.05" max="10" step="0.05" value="${p.timeScale}" /></span>
        <span class="control-val" id="val-timescale" hidden>${p.timeScale}×</span>
      </div>
      <nav class="hud-bottom-dock" aria-label="Керування сценою">
        <button class="btn dock-button" data-open="scenes" aria-controls="sheet-scenes" aria-label="Сцени" title="Сцени">${ICONS.scenes}</button>
        <button class="btn dock-button" data-open="camera" aria-controls="sheet-camera" aria-label="Камера" title="Камера">${ICONS.camera}</button>
        <button class="btn dock-button" data-open="create" aria-controls="sheet-create" aria-label="Створити" title="Створити">${ICONS.create}</button>
        <button class="btn dock-button" data-open="settings" aria-controls="settings-panel" aria-label="Налаштування" title="Налаштування">${ICONS.sliders}</button>
      </nav>
    `;
}
