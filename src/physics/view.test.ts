// Issue 52: the picture only reads the result of the calculation. `npx tsc --noEmit` fails
// when one of these writes starts to compile; .dependency-cruiser.json keeps render off engine.ts.
import { expect, test } from 'vitest';
import { PhysicsEngine } from './engine.ts';
import type { PhysicsView } from './view.ts';

function writes(view: PhysicsView): void {
  // @ts-expect-error no new body list
  view.bodies = [];
  // @ts-expect-error no added body
  view.bodies.push(view.bodies[0]);
  // @ts-expect-error no reweighed body
  view.bodies[0].mass = 0;
  // @ts-expect-error no changed setting
  view.config.G = 0;
  // @ts-expect-error no moved merger
  view.lastMerger!.time = 0;
  // @ts-expect-error no changed density
  view.donorDensity.set(0, 0);
  // @ts-expect-error no body behind a tide
  view.tidalField(view.bodies[0])!.source.mass = 0;
  // @ts-expect-error no clock
  view.simTime = 0;
  // @ts-expect-error no stepping
  view.update(1);
}

test('the engine serves as the view of the picture', () => {
  const view: PhysicsView = new PhysicsEngine();
  expect(view.bodies).toEqual([]);
  expect(writes).toBeTypeOf('function');
});
