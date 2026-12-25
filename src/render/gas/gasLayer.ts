import type { PhysicsEngine } from '../../physics/engine.ts';
import type { MassiveBody } from '../../physics/types.ts';
import { GpuGas, type GasHole, type GasView } from './gpuGas.ts';
import { nextGasCount, seedGas } from './seed.ts';

/** Most GPU parcels; four to a CPU parcel, so the particle slider still counts. */
const PARCELS = 100_000;
/** Milliseconds ignored after a change, then measured. */
const WARMUP = 2000;
const WINDOW = 3000;

/**
 * The continuous gas of two or more holes, drawn on its own canvas over the
 * scene. It takes over from the CPU disk parcels while the device keeps 30
 * frames a second, and stays away where it cannot.
 */
export class GasLayer {
  private gas: GpuGas | null = null;
  private readonly canvas: HTMLCanvasElement;
  private readonly seeded = new Set<MassiveBody>();
  private cap = PARCELS;
  private slots = 0;
  private simTime = 0;
  private since = 0;
  private last = 0;
  private frames = 0;

  constructor(scene: HTMLCanvasElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'gas';
    this.canvas.style.cssText =
      'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;mix-blend-mode:screen;display:none';
    scene.after(this.canvas);
    void GpuGas.create(this.canvas).then((gas) => (this.gas = gas));
  }

  /** True when this frame's disk gas comes from the graphics card. */
  frame(engine: PhysicsEngine, view: GasView, drawnHoles: readonly GasHole[]): boolean {
    const gas = this.gas;
    if (!gas) return false;
    const holes = engine.bodies.filter((b) => b.active && b.kind === 'black_hole');
    // A new hole brings new gas; a reloaded scene restarts the clock; the
    // particle slider changes the parcel count.
    const resized = Math.abs(engine.particles.count - this.slots) > 0.3 * this.slots;
    if (engine.simTime < this.simTime || resized || holes.some((h) => !this.seeded.has(h))) {
      this.seeded.clear();
      // One hole has its continuous painted disk already.
      if (holes.length >= 2) {
        const data = seedGas(engine, Math.min(this.cap, 4 * engine.particles.count), Math.random);
        if (data.some((x) => x !== 0)) {
          gas.load(data);
          holes.forEach((h) => this.seeded.add(h));
          this.since = 0;
        }
      }
      this.simTime = engine.simTime;
      this.slots = engine.particles.count;
    }
    if (!this.seeded.size || gas.error || !this.fastEnough()) {
      this.canvas.style.display = 'none';
      return false;
    }
    this.canvas.style.display = 'block';
    gas.step(holes.map((b) => ({
      x: b.posX, y: b.posY, z: b.posZ, vx: b.velX, vy: b.velY, vz: b.velZ, mass: b.mass * engine.config.G, rs: b.radius,
    })), Math.min(0.2, engine.simTime - this.simTime));
    this.simTime = engine.simTime;
    gas.render(view, drawnHoles);
    return true;
  }

  private fastEnough(): boolean {
    const now = performance.now();
    // A hidden tab or a long stall says nothing about the device.
    if (!this.since || now - this.last > 500) {
      this.since = now;
      this.frames = 0;
    }
    this.last = now;
    if (now - this.since < WARMUP) return true;
    this.frames++;
    if (now - this.since < WARMUP + WINDOW) return true;
    const count = nextGasCount(this.cap, (1000 * this.frames) / (now - this.since - WARMUP));
    if (count !== this.cap) {
      this.cap = count;
      // Fewer parcels: seed again on the next frame. None: give up the layer.
      this.seeded.clear();
      if (!count) {
        this.gas?.destroy();
        this.gas = null;
        this.canvas.remove();
      }
    }
    this.since = now;
    this.frames = 0;
    return count > 0;
  }

  dispose(): void {
    this.gas?.destroy();
    this.gas = null;
    this.canvas.remove();
  }
}
