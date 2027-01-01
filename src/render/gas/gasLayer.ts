import type { PhysicsEngine } from '../../physics/engine.ts';
import type { MassiveBody } from '../../physics/types.ts';
import { GpuGas, type GasHole, type GasView } from './gpuGas.ts';
import { GAS_STRIDE, gasCapFor, PARCELS, seedGas } from './seed.ts';

/** Frames of gas timed once to learn what the device carries. */
const MEASURED = 8;

/** Disk axis turned so that gas orbits the way the hole spins. */
function diskOf(b: MassiveBody): [number, number, number, number] {
  const way = b.spin >= 0 ? 1 : -1;
  return [way * b.diskNormalX, way * b.diskNormalY, way * b.diskNormalZ, b.diskOuterMul];
}

/**
 * The continuous gas of two or more holes, drawn on its own canvas over the
 * scene. The first gas it gets is timed once, unseen: that sets the number of
 * parcels for the whole visit, so a later lag changes nothing.
 */
export class GasLayer {
  private gas: GpuGas | null = null;
  private readonly canvas: HTMLCanvasElement;
  private readonly seeded = new Set<MassiveBody>();
  private cap = PARCELS;
  private target = 0;
  private retryAt = 0;
  private simTime = 0;
  private speed: 'unknown' | 'measuring' | 'known' = 'unknown';
  /** Parcels on the card now. */
  private loaded = 0;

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
          this.loaded = data.length / GAS_STRIDE;
          holes.forEach((h) => this.seeded.add(h));
        } else {
          // No disk parcels to start from yet: look again in a second.
          this.retryAt = performance.now() + 1000;
        }
      }
      this.simTime = time;
      this.target = engine.targetParticleCount;
    }
    // After a merger the gas stays: its tails do not vanish with the second hole.
    if (!this.seeded.size || holes.length > 4 || gas.error) {
      this.canvas.style.display = 'none';
      return false;
    }
    this.canvas.style.display = 'block';
    const lag = engine.frameLag;
    const states = holes.map((b) => ({
      x: b.posX + lag * b.velX, y: b.posY + lag * b.velY, z: b.posZ + lag * b.velZ,
      vx: b.velX, vy: b.velY, vz: b.velZ, mass: b.mass * engine.config.G, rs: b.radius,
      disk: diskOf(b),
    }));
    const model = {
      newtonian: !engine.config.usePaczynskiWiita, viscosity: engine.config.viscosityAlpha,
      feed: engine.config.enableAccretionFeed,
    };
    const advance = (dt: number) => {
      gas.step(states, dt, model);
      gas.render(view, drawnHoles);
    };
    if (this.speed !== 'known') {
      // Hidden, not removed: the gas is drawn at the size it will have.
      this.canvas.style.visibility = 'hidden';
      if (this.speed === 'unknown') void this.measure(gas, () => advance(1 / 60));
      return false;
    }
    this.canvas.style.visibility = '';
    advance(Math.min(0.2, time - this.simTime));
    this.simTime = Math.max(this.simTime, time);
    return true;
  }

  private async measure(gas: GpuGas, frame: () => void): Promise<void> {
    this.speed = 'measuring';
    try {
      // The first frame builds what the card builds once. Reading back waits for the card.
      frame();
      await gas.read();
      const start = performance.now();
      for (let i = 0; i < MEASURED; i++) frame();
      await gas.read();
      // The layer is gone, or a hidden tab says nothing about the device.
      if (this.gas !== gas || document.hidden) {
        this.speed = 'unknown';
        return;
      }
      this.cap = gasCapFor((performance.now() - start) / MEASURED, this.loaded);
    } catch {
      // A card that fails here reports the error itself, and the layer stays away.
    }
    this.speed = 'known';
    // Seed again with the count that stays; the timed frames moved this gas.
    this.seeded.clear();
    if (!this.cap) {
      this.gas?.destroy();
      this.gas = null;
      this.canvas.remove();
    }
  }

  dispose(): void {
    this.gas?.destroy();
    this.gas = null;
    this.canvas.remove();
  }
}
