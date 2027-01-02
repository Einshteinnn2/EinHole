import type { RelativisticRenderer } from '../render/pipeline.ts';
import type { ScenePresetId } from '../scenes/presets.ts';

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

/** What the saved sets need from the rest of the HUD. */
export interface PresetPanelHost {
  build: (name: string) => UserPresetPayload;
  apply: (payload: UserPresetPayload) => void;
  sceneId: () => ScenePresetId;
  /** Count of the user's scene and setting choices: a file read that one of them overtakes is dropped. */
  choice: () => number;
  claimChoice: () => number;
}

/** Saved sets: the list in local storage, and JSON export and import. */
export class PresetPanel {
  private readonly select: HTMLSelectElement;
  /** The set deleted last, while the same button can bring it back. */
  private deleted: UserPresetPayload | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: PresetPanelHost,
  ) {
    this.select = this.q('#preset-select') as HTMLSelectElement;
    this.bind();
    this.refreshPresetList();
  }

  private q(sel: string): HTMLElement {
    const el = this.root.querySelector(sel);
    if (!el) throw new Error(`Missing HUD element: ${sel}`);
    return el as HTMLElement;
  }

  private bind(): void {
    this.q('#btn-preset-save').addEventListener('click', () => this.saveCurrentPreset());
    this.q('#btn-preset-load').addEventListener('click', () => this.loadSelectedPreset());
    this.q('#btn-preset-delete').addEventListener('click', () => this.deleteOrRestorePreset());
    this.select.addEventListener('change', () => {
      this.deleted = null;
      this.syncPresetControls();
    });
    this.q('#btn-preset-export').addEventListener('click', () => this.exportJson());
    (this.q('#ctl-preset-import') as HTMLInputElement).addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) void this.importJson(file);
      // The same file can be chosen again.
      (e.target as HTMLInputElement).value = '';
    });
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
    this.select.replaceChildren(
      new Option('— Збережені набори —', ''),
      ...names.map((name) => new Option(name, name)),
    );
    this.syncPresetControls();
  }

  private syncPresetControls(): void {
    const load = this.q('#btn-preset-load') as HTMLButtonElement;
    load.disabled = !this.select.value;
    load.title = load.disabled ? 'Виберіть збережений набір' : '';
    const remove = this.q('#btn-preset-delete') as HTMLButtonElement;
    remove.disabled = load.disabled && !this.deleted;
    remove.title = remove.disabled ? load.title : '';
    remove.textContent = this.deleted ? 'Повернути' : 'Видалити';
  }

  private deleteOrRestorePreset(): void {
    const all = this.getStoredPresets();
    const back = this.deleted;
    const name = back?.name ?? this.select.value;
    if (back) {
      all[name] = back;
      this.deleted = null;
    } else if (all[name]) {
      this.deleted = all[name];
      delete all[name];
    } else return;
    this.storePresets(all, back ? name : '');
  }

  private storePresets(all: Record<string, UserPresetPayload>, chosen: string): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
      this.refreshPresetList();
      this.select.value = chosen;
      this.syncPresetControls();
    } catch {
      // Ignore storage quota errors gracefully
    }
  }

  private saveCurrentPreset(): void {
    const name = `Набір ${new Date().toLocaleTimeString('uk-UA')}`;
    const all = this.getStoredPresets();
    all[name] = this.host.build(name);
    this.deleted = null;
    this.storePresets(all, name);
  }

  private loadSelectedPreset(): void {
    const name = this.select.value;
    if (!name) return;
    const all = this.getStoredPresets();
    if (all[name]) {
      this.host.apply(all[name]);
    }
  }

  private exportJson(): void {
    const payload = this.host.build(`einhole_${this.host.sceneId()}`);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `einhole-preset-${this.host.sceneId()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  private async importJson(file: File): Promise<void> {
    const chosenBefore = this.host.claimChoice();
    try {
      const text = await file.text();
      if (this.host.choice() !== chosenBefore) return;
      const parsed = JSON.parse(text) as UserPresetPayload;
      if (parsed && parsed.sceneId && parsed.render && parsed.physics) {
        this.host.apply(parsed);
      }
    } catch {
      // Ignore malformed JSON gracefully
    }
  }
}
