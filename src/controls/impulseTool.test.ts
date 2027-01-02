// One click of the push tool must be seen: it moves disk gas by a good part of its orbital speed.
import * as THREE from 'three';
import { expect, test } from 'vitest';
import { PhysicsEngine } from '../physics/engine.ts';
import { PARTICLE_FLAG_ALIVE } from '../physics/particlePool.ts';
import { loadScenePreset } from '../scenes/presets.ts';
import { InteractionController } from './interactionController.ts';

test('a click with the push tool changes the speed of nearby disk gas by half its orbital speed', () => {
  const engine = new PhysicsEngine();
  loadScenePreset(engine, 'gargantua', 25000);
  engine.step(1 / 60);
  const p = engine.particles, hole = engine.bodies[0];

  // The mean orbital speed of the disk gas where the click lands.
  let speed = 0, parcels = 0;
  for (let i = 0; i < p.count; i++) {
    if (!(p.flags[i] & PARTICLE_FLAG_ALIVE) || Math.abs(Math.hypot(p.posX[i] - hole.posX, p.posZ[i] - hole.posZ) - 8) > 0.5) continue;
    speed += Math.hypot(p.velX[i] - hole.velX, p.velY[i] - hole.velY, p.velZ[i] - hole.velZ);
    parcels++;
  }
  expect(parcels).toBeGreaterThan(100);

  const controller = Object.assign(Object.create(InteractionController.prototype), {
    engine, tool: 'impulse', impulsePoint: new THREE.Vector3(), touchPointers: new Set(),
    impulseConfig: { mode: 'swirl', radius: 10, strength: 1.8 },
    getPlaneHit: (_: unknown, out: THREE.Vector3) => out.set(hole.posX + 8, 0, hole.posZ),
  }) as { onPointerDown(e: object): void };
  controller.onPointerDown({ pointerType: 'mouse', button: 0, clientX: 0, clientY: 0 });

  // 3 units from the click, as far as the gas under a finger is.
  const { strength, radius } = engine.impulses[0];
  expect(strength * (1 - 3 / radius) ** 2).toBeGreaterThan(0.5 * (speed / parcels));
});
