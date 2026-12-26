import * as THREE from 'three';
import { createSeededRng } from '../physics/engine.ts';

const SIZE = 256;

/** Tiling fractal noise, one independent field per channel. */
export function createNoiseTexture(): THREE.DataTexture {
  const rng = createSeededRng(7);
  const data = new Uint8Array(SIZE * SIZE * 4).fill(255);
  for (let channel = 0; channel < 3; channel++) {
    const field = new Float32Array(SIZE * SIZE);
    let amplitude = 0.5;
    for (let period = 4; period <= 32; period *= 2) {
      const lattice = Float32Array.from({ length: period * period }, () => rng());
      for (let y = 0; y < SIZE; y++) {
        const fy = (y / SIZE) * period;
        const iy = Math.floor(fy), ty = (fy - iy) ** 2 * (3 - 2 * (fy - iy));
        const row0 = (iy % period) * period, row1 = ((iy + 1) % period) * period;
        for (let x = 0; x < SIZE; x++) {
          const fx = (x / SIZE) * period;
          const ix = Math.floor(fx), tx = (fx - ix) ** 2 * (3 - 2 * (fx - ix));
          const next = (ix + 1) % period;
          const top = lattice[row0 + ix] + (lattice[row0 + next] - lattice[row0 + ix]) * tx;
          const bottom = lattice[row1 + ix] + (lattice[row1 + next] - lattice[row1 + ix]) * tx;
          field[y * SIZE + x] += amplitude * (top + (bottom - top) * ty);
        }
      }
      amplitude *= 0.55;
    }
    let min = Infinity, max = -Infinity;
    for (const v of field) { min = Math.min(min, v); max = Math.max(max, v); }
    for (let i = 0; i < field.length; i++) data[i * 4 + channel] = ((field[i] - min) / (max - min)) * 255;
  }
  const texture = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  // Far away the fine streaks average out instead of shimmering.
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
