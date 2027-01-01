import type { PhysicsEngine } from '../../physics/engine.ts';
import { MAX_PARTICLES, type MassiveBody } from '../../physics/types.ts';
import { GpuGas, type GasHole, type GasView } from './gpuGas.ts';
import { nextGasCount, seedGas } from './seed.ts';

/** Most GPU parcels; four to a CPU parcel, so the particle slider still counts. */
const PARCELS = 4 * MAX_PARTICLES;
/** Milliseconds ignored after a change, then measured. */
const WARMUP = 2000;
const WINDOW = 3000;

/** Disk axis turned so that gas orbits the way the hole spins. */
function diskOf(b: MassiveBody): [number, number, number, number] {
  const way = b.spin >= 0 ? 1 : -1;
  return [way * b.diskNormalX, way * b.diskNormalY, way * b.diskNormalZ, b.diskOuterMul];
}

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
  private target = 0;
  private retryAt = 0;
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
    // A scene without holes keeps no gas from the scene before; the speed verdict stays.
    if (!holes.length) this.seeded.clear();
    // Drawn time: the holes are shown ahead of the last physics step.
    const time = engine.simTime + engine.frameLag;
    // A new hole brings new gas; a reloaded scene restarts the clock; the
    // particle slider changes the parcel count.
    const resized = engine.targetParticleCount !== this.target;
    if (time < this.simTime - 0.05 || resized || (performance.now() >= this.retryAt && holes.some((h) => !this.seeded.has(h)))) {
      this.seeded.clear();
      // One hole has its continuous painted disk already. The shader holds four.
      if (holes.length >= 2 && holes.length <= 4) {
        const data = seedGas(engine, Math.min(this.cap, 4 * engine.targetParticleCount), Math.random);
        if (data.some((x) => x !== 0)) {
          gas.load(data);
          holes.forEach((h) => this.seeded.add(h));
          this.since = 0;
        } else {
          // No disk parcels to start from yet: look again in a second.
          this.retryAt = performance.now() + 1000;
        }
      }
      this.simTime = time;
      this.target = engine.targetParticleCount;
    }
    // After a merger the gas stays: its tails do not vanish with the second hole.
    if (!this.seeded.size || holes.length > 4 || gas.error || !this.fastEnough()) {
      this.canvas.style.display = 'none';
      return false;
    }
    this.canvas.style.display = 'block';
    const lag = engine.frameLag;
    gas.step(holes.map((b) => ({
      x: b.posX + lag * b.velX, y: b.posY + lag * b.velY, z: b.posZ + lag * b.velZ,
      vx: b.velX, vy: b.velY, vz: b.velZ, mass: b.mass * engine.config.G, rs: b.radius,
      disk: diskOf(b),
    })), Math.min(0.2, time - this.simTime), {
      newtonian: !engine.config.usePaczynskiWiita, viscosity: engine.config.viscosityAlpha,
      feed: engine.config.enableAccretionFeed,
    });
    this.simTime = Math.max(this.simTime, time);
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
    // Step down from what runs, not from a cap above it; below 100 000 the cap steps as before.
    const from = Math.min(this.cap, Math.max(4 * this.target, 100_000));
    const count = nextGasCount(from, (1000 * this.frames) / (now - this.since - WARMUP));
    if (count !== from) {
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
    return this.cap > 0;
  }

  dispose(): void {
    this.gas?.destroy();
    this.gas = null;
    this.canvas.remove();
  }
}
