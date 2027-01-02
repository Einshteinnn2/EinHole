import { timeScaleOf, type SettingsStore } from './settings.ts';

/** The one place that writes settings into the running scene. */
export function bindSettings(store: SettingsStore, engine: { config: { timeScale: number } }): void {
  const writeSpeed = () => { engine.config.timeScale = timeScaleOf(store.getState()); };
  store.subscribe((s) => s.speed, writeSpeed);
  writeSpeed();
}
