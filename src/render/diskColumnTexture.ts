/** The gas of a lone hole's disk, mapped to the coordinates the ray march samples. */
import * as THREE from 'three';
import type { PhysicsView } from '../physics/view.ts';
import { PARTICLE_FLAG_TIDAL } from '../physics/particlePool.ts';
import { columnMass, type ColumnFrame } from './gas/column.ts';
import type { DiskGas } from './gas/pass.ts';
import type { RenderSettings } from './types.ts';

const GAS_SIZE = 96;
// Mass of the full disk of a scene (see populateDiskParticles): it draws at full density.
const FULL_DISK_MASS = 0.25;

export class DiskColumnTexture {
  private readonly mass = new Float32Array(GAS_SIZE * GAS_SIZE);
  private readonly pixels = new Uint8Array(GAS_SIZE * GAS_SIZE).fill(128);
  readonly texture = new THREE.DataTexture(this.pixels, GAS_SIZE, GAS_SIZE, THREE.RedFormat);
  /** The share of a full disk that is left: it scales the optical depth. */
  massFactor = 0;
  private gasTime = -Infinity;
  private gasRadius = 0;
  /** The card's disk grid in the texture now; null: the CPU parcels alone. */
  private gasColumn: Float32Array | null = null;
  private gasThickness = 0;
  private gasDensity = 0;
  private readonly normal = new THREE.Vector3();
  private readonly across = new THREE.Vector3();
  private readonly down = new THREE.Vector3();

  constructor() {
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
  }

  invalidate(): void {
    this.gasTime = -Infinity;
    this.gasColumn = null;
    this.massFactor = 0;
  }

  // Map the simulated gas to the same disk coordinates as sampleAccretionDisk.
  // Accumulate mass rather than counts so particle resolution can change.
  /** `hole`: position and drawn horizon; `axis`: disk normal; `disk`: inner and outer radius. */
  update(engine: PhysicsView, gas: DiskGas, settings: RenderSettings, hole: THREE.Vector4, axis: THREE.Vector4, disk: THREE.Vector4): void {
    const time = engine.simTime;
    const radius = disk.y;
    const inner = disk.x;
    if (radius <= inner || !engine.particles.aliveCount) {
      this.invalidate();
      return;
    }
    // Throttle only continuous simulation updates, never paused control edits.
    const due = !(time >= this.gasTime && time - this.gasTime < 1 / 15 &&
        this.gasThickness === settings.diskThickness && this.gasDensity === settings.diskDensity &&
        (time === this.gasTime ? radius === this.gasRadius : Math.abs(radius - this.gasRadius) < 0.01 * radius));
    const { x, y, z } = axis;
    const normal = this.normal.set(x, y, z).normalize();
    const t1 = this.across;
    if (Math.abs(normal.y) < 0.9) t1.set(0, 1, 0);
    else t1.set(1, 0, 0);
    t1.cross(normal).normalize();
    const t2 = this.down.crossVectors(normal, t1);
    const side = GAS_SIZE;
    const frame: ColumnFrame = {
      origin: [hole.x, hole.y, hole.z], across: t1.toArray(), down: t2.toArray(), normal: normal.toArray(),
      inner, radius, height: hole.w * settings.diskThickness, side,
    };
    // Where the gas of the card runs, its grid is the disk; the CPU adds the torn gas it still holds.
    const card = gas.column(frame, due);
    if (!due && card === this.gasColumn) return;
    this.gasColumn = card;
    this.gasTime = time;
    this.gasThickness = settings.diskThickness;
    this.gasDensity = settings.diskDensity;
    this.gasRadius = radius;
    const mass = this.mass;
    mass.fill(0);
    columnMass(engine.particles, frame, mass, card ? PARTICLE_FLAG_TIDAL : 0);
    const offset = (side - 1) / 2;
    let total = 0;
    for (let i = 0; i < mass.length; i++) {
      if (card) mass[i] += card[i];
      total += mass[i];
    }
    // Local contrast is normalized to the mean, but optical depth must fall
    // with the absolute mass remaining in the emitting annulus.
    this.massFactor = THREE.MathUtils.smoothstep(total / settings.diskDensity, 0, FULL_DISK_MASS);
    const mean = total / (Math.PI * offset * offset);
    // A compact binomial kernel suppresses noise from individual parcels.
    this.pixels.fill(0);
    for (let y = 1; y < side - 1; y++) {
      for (let i = y * side + 1; i < (y + 1) * side - 1; i++) {
        const sum = 4 * mass[i] + 2 * (mass[i-1] + mass[i+1] + mass[i-side] + mass[i+side])
          + mass[i-side-1] + mass[i-side+1] + mass[i+side-1] + mass[i+side+1];
        this.pixels[i] = Math.round(255 * sum / (sum + 16 * mean + 1e-12));
      }
    }
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
