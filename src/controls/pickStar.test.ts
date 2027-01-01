// A click picks the star under the pointer, whether light is traced to it or it is a mesh.
import * as THREE from 'three';
import { expect, test } from 'vitest';
import type { MassiveBody } from '../physics/types.ts';
import { InteractionController } from './interactionController.ts';

const star = (id: number, x: number) => ({ id, active: true, kind: 'star', posX: x, posY: 0, posZ: 0, radius: 1 }) as MassiveBody;
// Listed newest first: the order of the list must not decide which star is the traced one.
const bodies = [star(2, 10), star(1, -10)];

/** Click on the point of the scene at height 0 and the given x. The traced star has id 1. */
function pick(x: number) {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, 0, 50);
  camera.updateMatrixWorld();
  const at = new THREE.Vector3(x, 0, 0).project(camera);
  const controller = Object.assign(Object.create(InteractionController.prototype), {
    canvas: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) },
    ndc: new THREE.Vector2(),
    raycaster: new THREE.Raycaster(),
    engine: { bodies },
    // The traced surface is hit only where the traced star is drawn.
    renderer: { camera, tracedStarId: 1, tracedStarDistance: () => (x === -10 ? 49 : Infinity) },
  }) as { pickBody(e: { clientX: number; clientY: number }): MassiveBody | null };
  return controller.pickBody({ clientX: (at.x + 1) * 50, clientY: (1 - at.y) * 50 })?.id;
}

test('a click picks the traced star, a mesh star, or nothing', () => {
  expect(pick(-10)).toBe(1);
  expect(pick(10)).toBe(2);
  expect(pick(0)).toBeUndefined();
});
