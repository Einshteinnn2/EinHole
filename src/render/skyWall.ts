/** The far wall of the scene: the star maps and the lights that flare on it. */
import * as THREE from 'three';
import starsUrl from './sky/stars.webp';
import milkyWayUrl from './sky/milkyway.webp';
import { GAS_READY } from './gas/gasLayer.ts';
import { SKY_ANISOTROPY } from './shaders/sky.glsl.ts';

/** A star map; the sky stays black until it arrives, then a paused scene draws again. */
function loadSkyMap(url: string): THREE.Texture {
  const map = new THREE.TextureLoader().load(url, () => window.dispatchEvent(new Event(GAS_READY)),
    undefined, () => console.error(`Sky map failed to load: ${url}`));
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.anisotropy = SKY_ANISOTROPY; // three.js lowers it to the limit of the card
  return map;
}

export class SkyWall {
  readonly maps = [starsUrl, milkyWayUrl].map(loadSkyMap);
  readonly flashes = [0, 1, 2].map(() => ({ uniform: new THREE.Vector4(0, 1, 0, 0), born: 0, life: 0 }));

  /** Lights that ignite, swell and die at random places on the wall. */
  update(seconds: number): void {
    for (const flash of this.flashes) {
      const age = seconds - flash.born;
      if (age >= flash.life) {
        const z = Math.random() * 1.4 - 0.7;
        const angle = Math.random() * Math.PI * 2;
        const ring = Math.sqrt(1 - z * z);
        flash.uniform.set(ring * Math.cos(angle), z, ring * Math.sin(angle), 0);
        flash.born = seconds;
        flash.life = 60 + Math.random() * 90;
        continue;
      }
      // Fast ignition, long afterglow.
      const t = age / flash.life;
      flash.uniform.w = Math.min(1, t * 3) * (1 - t) ** 2 * 0.6;
    }
  }

  dispose(): void {
    this.maps.forEach((map) => map.dispose());
  }
}
