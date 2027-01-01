// A click picks the star under the pointer: its traced image beside a hole, else its mesh.
import * as THREE from 'three';
import { expect, test } from 'vitest';
import type { MassiveBody } from '../physics/types.ts';
import { InteractionController } from './interactionController.ts';

const star = (id: number, x: number) => ({ id, active: true, kind: 'star', posX: x, posY: 0, posZ: 0, radius: 1 }) as MassiveBody;
// Listed newest first: the order of the list must not decide which star is the traced one.
const bodies = [star(2, 10), star(1, -10)];

/** Click on the point of the scene at height 0 and the given x. With a hole, the image of
 *  star 1 is drawn at x = 0, away from its own place. */
function pick(x: number, hole: boolean) {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, 0, 50);
  camera.updateMatrixWorld();
  const at = new THREE.Vector3(x, 0, 0).project(camera);
  const controller = Object.assign(Object.create(InteractionController.prototype), {
    canvas: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) },
    ndc: new THREE.Vector2(),
    raycaster: new THREE.Raycaster(),
    engine: { bodies },
    // No hole: no trace. With one, the traced surface is hit only where a body is seen.
    renderer: { camera, tracedStarId: x === 0 ? 1 : null, tracedStarDistance: () => (!hole ? null : x === 0 ? 49 : Infinity) },
  }) as { pickBody(e: { clientX: number; clientY: number }): MassiveBody | null };
  return controller.pickBody({ clientX: (at.x + 1) * 50, clientY: (1 - at.y) * 50 })?.id;
}

test('a click picks the star that is seen under the pointer', () => {
  expect(pick(0, true)).toBe(1);
  expect(pick(-10, true)).toBeUndefined();
  expect(pick(10, true)).toBeUndefined();
  expect(pick(-10, false)).toBe(1);
  expect(pick(10, false)).toBe(2);
  expect(pick(0, false)).toBeUndefined();
});
