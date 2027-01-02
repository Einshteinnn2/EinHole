/** The settings of one object: the selected body, apart from the settings of the scene. */
import type { PhysicsEngine } from '../physics/engine.ts';
import type { MassiveBody } from '../physics/types.ts';

/** The selected body, else the first hole. */
export const objectShown = (engine: PhysicsEngine, selected: MassiveBody | null): MassiveBody | undefined =>
  selected?.active ? selected : engine.bodies.find((b) => b.active && b.kind === 'black_hole');

/**
 * Beside other holes the value belongs to the shown hole alone. A lone hole's disk is the
 * scene's, so that saved sets keep it: then this returns true and the caller writes the scene.
 */
export function setHoleSetting(engine: PhysicsEngine, selected: MassiveBody | null, key: 'diskTemperature' | 'viscosity', value: number): boolean {
  const hole = objectShown(engine, selected);
  if (hole?.kind !== 'black_hole') return false;
  if (engine.bodies.some((b) => b !== hole && b.active && b.kind === 'black_hole')) {
    hole[key] = value;
    return false;
  }
  delete hole[key];
  return true;
}

export function syncObjectPanel(q: (selector: string) => HTMLElement, body: MassiveBody | undefined,
  scene: { temperature: number; viscosity: number }, lock: (id: string, locked: boolean) => void): void {
  const slider = (id: string, value: number, text: string) => {
    (q(`#ctl-${id}`) as HTMLInputElement).value = String(value);
    q(`#val-${id}`).textContent = text;
  };
  const stellar = body && body.kind !== 'black_hole';
  const mass = q('#ctl-mass') as HTMLInputElement;
  mass.min = stellar ? '0.01' : '5';
  mass.step = stellar ? '0.01' : '0.5';
  slider('mass', body?.mass ?? 5, body?.mass.toFixed(4) ?? '—');
  q('#object-title').textContent = body ? `Обʼєкт: ${body.name}` : 'Обʼєкт не вибрано';
  const disk = body?.kind === 'black_hole' ? body : undefined;
  const temperature = disk?.diskTemperature ?? scene.temperature;
  const viscosity = disk?.viscosity ?? scene.viscosity;
  slider('temp', temperature, `${Math.round(temperature * 100)}%`);
  slider('visc', viscosity, viscosity.toFixed(2));
  lock('mass', !body);
  lock('temp', !disk);
  lock('visc', !disk);
}
