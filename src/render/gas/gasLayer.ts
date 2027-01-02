import type { PhysicsEngine } from '../../physics/engine.ts';
import { MAX_PARTICLES, type MassiveBody } from '../../physics/types.ts';
import { GpuGas, type GasBody, type GasHole, type GasModel, type GasView } from './gpuGas.ts';
import type { ColumnFrame } from './column.ts';
import { carryGas, FEWEST, FULL, seedGas } from './seed.ts';

/** Most GPU parcels; four to a CPU parcel, so the particle slider still counts. */
const PARCELS = 4 * MAX_PARTICLES;

/** Counts timed on the device, cheapest first; the last that fits stays, else the fewest. */
const CAPS = [50_000, FULL, PARCELS];
/** Longest a frame of gas may take: half of a frame at 30 a second; the scene has the rest. */
const BUDGET_MS = 16;
/** Frames in each of two timed windows. The faster window counts: a stall is not the card's speed. */
const MEASURED = 4;
/** What a timed frame advances: a two-hole scene runs at speed 3, so this is its frame at 30 a second. */
const TIMED_DT = 3 / 30;
/** Drawing pixels per CSS pixel of the gas on a large screen: the gas is smooth. */
const GAS_SCALE = 0.5;
/** Sent on the window when the gas may be drawn, so that a paused scene draws it. */
export const GAS_READY = 'einhole-gas-ready';

/** Disk axis turned so that gas orbits the way the hole spins. */
function diskOf(b: MassiveBody): [number, number, number, number] {
  const way = b.spin >= 0 ? 1 : -1;
  return [way * b.diskNormalX, way * b.diskNormalY, way * b.diskNormalZ, b.diskOuterMul];
}

/**
 * Everything that pulls the gas, and the settings of the law, as the CPU engine has them.
 * Bodies are at their drawn places: ahead of the last physics step.
 * @public Also imported by scripts/gas-check.html (gasBody.law.test.ts).
 */
export function gasForces(engine: PhysicsEngine, denser = 1): { holes: GasHole[]; solids: GasBody[]; model: GasModel } {
  const lag = engine.frameLag;
  const holes: GasHole[] = [], solids: GasBody[] = [];
  for (const b of engine.bodies) {
    if (!b.active) continue;
    const state = {
      id: b.id,
      x: b.posX + lag * b.velX, y: b.posY + lag * b.velY, z: b.posZ + lag * b.velZ,
      vx: b.velX, vy: b.velY, vz: b.velZ, mass: b.mass * engine.config.G,
    };
    if (b.kind === 'black_hole') holes.push({ ...state, rs: b.radius, disk: diskOf(b), viscosity: b.viscosity });
    else solids.push({ ...state, radius: b.radius });
  }
  const model = {
    newtonian: !engine.config.usePaczynskiWiita, viscosity: engine.config.viscosityAlpha,
    softening: engine.config.softening,
    // The gas slider since the parcels were made scales the mass of each, here through G.
    G: engine.config.G * denser,
    feed: engine.config.enableAccretionFeed, ringSupply: engine.ringSupply,
  };
  return { holes, solids, model };
}

/**
 * The continuous gas of two or more holes, drawn on its own canvas over the
 * scene. The first gas it gets is timed once, unseen: that sets the number of
 * parcels for the whole visit, so a later lag changes nothing. A slow device
 * gets fewer parcels, never none; where the browser cannot run the gas, the
 * CPU disk parcels stay.
 */
export class GasLayer {
  /** engine.gasScale when the card got its parcels. */
  private seededScale = 1;
  private gas: GpuGas | null = null;
  /** Devices asked for after a loss: a card that keeps failing stays off. */
  private revivals = 0;
  private disposed = false;
  private readonly canvas: HTMLCanvasElement;
  private readonly seeded = new Set<MassiveBody>();
  private cap = PARCELS;
  private target = 0;
  private retryAt = 0;
  private simTime = 0;
  private speed: 'unknown' | 'measuring' | 'known' = 'unknown';

  /** The card's parcels on their way back, before the disk of a thrown hole joins them. */
  private carried: { card?: { data: Float32Array; thermal: Float32Array } } | null = null;

  /** True while the gas of the card is the gas of the scene (the last frame said so). */
  private live = false;
  private denser = 1;
  /** The card's column as it came, and scaled to the gas slider: the same object until either changes. */
  private raw: Float32Array | null = null;
  private scaled: Float32Array | null = null;
  private scaledBy = 1;

  constructor(scene: HTMLCanvasElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'gas';
    this.canvas.style.cssText =
      'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;mix-blend-mode:screen;display:none';
    scene.after(this.canvas);
    this.create();
  }

  private create(): void {
    void GpuGas.create(this.canvas, GAS_SCALE).then((gas) => {
      if (this.disposed) return gas?.destroy();
      this.gas = gas;
      // Also for the gas we destroy ourselves; by then this.gas is another one.
      void gas?.lost.then(() => this.gas === gas && this.revive(gas));
      // A paused scene takes the card's gas too.
      if (this.revivals) globalThis.dispatchEvent?.(new Event(GAS_READY));
    });
  }

  /**
   * The browser took the device away (a driver reset, a phone back from sleep): ask for a new one.
   * Its parcels are gone, so the gas starts again from the CPU copy. The count stays.
   */
  private revive(lost: GpuGas): void {
    // A paused scene draws this frame, and sees that the card's gas is gone.
    globalThis.dispatchEvent?.(new Event(GAS_READY));
    if (this.revivals >= 3) return;
    this.revivals++;
    this.gas = null;
    this.live = false;
    lost.destroy();
    this.seeded.clear();
    this.carried = null;
    this.raw = this.scaled = null;
    if (this.speed === 'measuring') this.speed = 'unknown';
    this.canvas.style.display = 'none';
    this.create();
  }

  /**
   * The disk grid of the card's gas, torn gas excluded, or null where the CPU parcels are the gas.
   * `ask` asks for a new one; it arrives later and sends GAS_READY, so that a paused scene draws it.
   */
  column(engine: PhysicsEngine, frame: ColumnFrame, ask: boolean): Float32Array | null {
    // The last frame's word; a scene loaded since (cardGas false) or a moved particle slider voids it.
    if (!this.live || !engine.cardGas || engine.targetParticleCount !== this.target || !this.gas) return null;
    if (ask) this.gas.askColumn(frame, () => globalThis.dispatchEvent?.(new Event(GAS_READY)));
    const column = this.gas.takeColumn();
    if (column !== this.raw || this.denser !== this.scaledBy) {
      this.raw = column;
      this.scaledBy = this.denser;
      this.scaled = column && column.map((m) => m * this.denser);
    }
    return this.scaled;
  }

  /** True when this frame's disk gas comes from the graphics card. */
  frame(engine: PhysicsEngine, view: GasView, drawnHoles: readonly GasHole[]): boolean {
    const onCard = this.drawCard(engine, view, drawnHoles);
    // Without the card the CPU parcels are the gas again, also in a paused scene. This frame's
    // parcel buffers are already packed: ask for one more.
    if (!onCard && engine.gasAsleep) {
      engine.wakeGas();
      globalThis.dispatchEvent?.(new Event(GAS_READY));
    }
    return onCard;
  }

  private drawCard(engine: PhysicsEngine, view: GasView, drawnHoles: readonly GasHole[]): boolean {
    // Until this frame says otherwise, the CPU counts the gas that falls into the holes.
    engine.cardGas = false;
    this.live = false;
    const gas = this.gas;
    if (!gas) return false;
    const holes = engine.bodies.filter((b) => b.active && b.kind === 'black_hole');
    // A scene without holes keeps no gas from the scene before; the speed verdict stays.
    if (!holes.length) this.seeded.clear();
    // Taken every frame: gas seeded later starts from CPU parcels, which have them already.
    const pushes = engine.impulses.splice(0);
    // The card is busy with the timed parcels: nothing of the scene goes to it now.
    if (this.speed === 'measuring') return false;
    // Drawn time: the holes are shown ahead of the last physics step.
    const time = engine.simTime + engine.frameLag;
    // A new hole brings new gas; a reloaded scene restarts the clock; the
    // particle slider changes the parcel count.
    const resized = engine.targetParticleCount !== this.target;
    const rewound = time < this.simTime - 0.05;
    const joined = holes.some((h) => !this.seeded.has(h));
    // A hole thrown into card gas: the gas stays on the card (carryGas). The CPU copy is from the
    // moment the card took over, so a new seed from it would set the scene back.
    const carry = !rewound && !resized && joined && holes.length >= 2 && holes.length <= 4 && holes.some((h) => this.seeded.has(h));
    if (carry) {
      this.carried ??= this.fetch(gas);
    } else if (rewound || resized || !holes.length || (performance.now() >= this.retryAt && joined)) {
      this.carried = null;
      this.seeded.clear();
      // One hole has its continuous painted disk already. The shader holds four.
      if (holes.length >= 2 && holes.length <= 4) {
        const data = seedGas(engine, Math.min(this.cap, 4 * engine.targetParticleCount), Math.random);
        if (data.some((x) => x !== 0)) {
          gas.load(data);
          engine.gasReloaded();
          this.seededScale = engine.gasScale;
          pushes.length = 0;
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
    // A lone hole's disk is painted, but the card is timed now, unseen: a second hole then gets its
    // gas on its first frame, and the CPU parcels do not show as grains while the card gets ready.
    const early = this.speed === 'unknown' && holes.length === 1 && !document.hidden && performance.now() >= this.retryAt;
    if ((!early && !this.seeded.size) || holes.length > 4 || gas.error) {
      this.canvas.style.display = 'none';
      return false;
    }
    this.canvas.style.display = 'block';
    const { holes: states, solids, model } = gasForces(engine, engine.gasScale / this.seededScale);
    /** Step the gas by dt, to the moment `ago` before the drawn time. */
    const advance = (dt: number, ago = 0) => {
      for (const push of pushes.splice(0)) gas.impulse(push);
      const then = <T extends GasHole | GasBody>(b: T): T =>
        (ago ? { ...b, x: b.x - ago * b.vx, y: b.y - ago * b.vy, z: b.z - ago * b.vz } : b);
      gas.step(states.map(then), dt, model, solids.map(then));
      gas.render(view, drawnHoles);
    };
    if (this.speed !== 'known') {
      // Hidden, not removed: the gas is drawn at the size it will have.
      this.canvas.style.visibility = 'hidden';
      // Parcels seeded from the scene's own gas: its density sets the cost.
      void this.measure(gas, (count) => seedGas(engine, count, Math.random), () => advance(TIMED_DT));
      return false;
    }
    this.canvas.style.visibility = '';
    // From here the gas of the card alone counts: what fell in earlier frames arrives now.
    engine.cardGas = true;
    this.live = true;
    const denser = (this.denser = engine.gasScale / this.seededScale);
    for (const f of gas.takeFallen()) {
      // Counted before a recentre(): the same boost as the bodies took.
      const { vx, vy, vz } = engine.thrown;
      engine.gasFell(f.id, f.mass * denser, f.weighed * denser,
        (f.px - f.weighed * vx) * denser, (f.py - f.weighed * vy) * denser, (f.pz - f.weighed * vz) * denser);
    }
    for (const f of gas.takePush()) engine.gasPush(f.id, f.px * denser, f.py * denser, f.pz * denser);
    const ring = gas.takeRing();
    if (ring) engine.gasRing(ring.id, ring.flux * denser);
    const back = this.carried?.card;
    if (back) {
      // The scene ran on while the card answered: the gas catches up, a second at most.
      const wait = Math.min(1, time - this.simTime);
      const { data, thermal } = carryGas(engine, back.data, back.thermal, denser, Math.random, wait);
      gas.load(data, thermal);
      holes.forEach((h) => this.seeded.add(h));
      this.carried = null;
      for (this.simTime = time - wait; time - this.simTime > 0.2; this.simTime += 0.2) {
        advance(0.2, time - this.simTime - 0.2);
      }
    }
    if (this.carried) {
      // Drawn but not stepped while it is read: the step after the load covers the wait.
      engine.impulses.unshift(...pushes);
      gas.render(view, drawnHoles);
      return true;
    }
    advance(Math.min(0.2, time - this.simTime));
    this.simTime = Math.max(this.simTime, time);
    return true;
  }

  /** Ask the card for its parcels; GAS_READY makes a paused scene take them too. */
  private fetch(gas: GpuGas): NonNullable<GasLayer['carried']> {
    const carried: NonNullable<GasLayer['carried']> = {};
    void Promise.all([gas.read(), gas.readThermal(), gas.settle()]).then(([data, thermal]) => {
      carried.card = { data, thermal };
      globalThis.dispatchEvent?.(new Event(GAS_READY));
    }, () => { /* The device is gone, and the gas with it. */ });
    return carried;
  }

  /** Once for a visit: how many parcels fit a frame on this device. */
  private async measure(gas: GpuGas, seed: (count: number) => Float32Array<ArrayBuffer>, frame: () => void): Promise<void> {
    // Every trial is seeded before the first wait: a scene change must not leave empty parcels to
    // time, which cost nothing and would give a weak device the largest count.
    const [smallest, ...larger] = CAPS;
    const first = seed(smallest!);
    if (!first.some((x) => x !== 0)) {
      this.retryAt = performance.now() + 1000;
      return;
    }
    const trials = [first, ...larger.map(seed)];
    this.speed = 'measuring';
    let cap = FEWEST;
    let timed = false;
    try {
      for (const [trial, count] of CAPS.entries()) {
        // Each trial is the gas a device would draw: its density sets the cost of the points.
        gas.load(trials[trial]!);
        // The first frame builds what the card builds once. Reading back waits for the card.
        frame();
        await gas.read();
        let ms = Infinity;
        for (let window = 0; window < 2; window++) {
          const start = performance.now();
          for (let i = 0; i < MEASURED; i++) frame();
          await gas.read();
          ms = Math.min(ms, (performance.now() - start) / MEASURED);
        }
        timed = true;
        if (ms > BUDGET_MS) break;
        cap = count;
      }
    } catch {
      // A failed read can come before the word that the device is lost: wait one task for it.
      await new Promise((done) => setTimeout(done));
      // A lost device says nothing about its speed: the next one is timed.
      if (gas.error?.startsWith('device lost')) {
        this.speed = 'unknown';
        return;
      }
      // No count ever ran: this browser cannot run the gas and keeps the disk of the CPU.
      // After a count that ran, a failed larger one leaves what fitted.
      if (!timed) cap = 0;
    }
    if (this.gas !== gas) return;
    // A hidden tab says nothing about the device: time it again later.
    this.speed = document.hidden ? 'unknown' : 'known';
    // Seed again: the timed parcels are not the scene's.
    this.seeded.clear();
    if (this.speed === 'known') {
      this.cap = cap;
      if (!cap) {
        gas.destroy();
        this.gas = null;
        this.canvas.remove();
      }
    }
    globalThis.dispatchEvent?.(new Event(GAS_READY));
  }

  dispose(): void {
    this.disposed = true;
    this.gas?.destroy();
    this.gas = null;
    this.canvas.remove();
  }
}
