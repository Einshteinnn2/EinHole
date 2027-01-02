/// <reference types="@webgpu/types" />
import { decodeFallen, decodePush, FALLEN_INTS, Places, PUSH_COUNTS_PER_GAS, type FallenGas, type GasPush } from './fallen.ts';
import type { GasView } from '../types.ts';
import type { GasBody, GasHole, GasModel } from './forces.ts';
import { DONOR_RATE, MAX_MASSIVE_BODIES, type ImpulseParams } from '../../physics/types.ts';
import { packFrame, type ColumnFrame } from './column.ts';
import { CELLS, CLEAR, COLUMN, DEPOSIT, DRAW, FIELD, GRAVITY, GRAVITY_PERIOD, HEAT, IMPULSE, KICK_DT, KICKS, MOVE, PARAMS_BYTES, POTENTIAL, RECOIL, SMOOTH, TONEMAP, HEAT_EVERY } from './gas.wgsl.ts';
import { FEWEST, FULL, GAS_STRIDE } from './seed.ts';

export type { FallenGas, GasBody, GasHole, GasModel };

export type { GasView };

/** Longest gravity substep in simulated seconds. */
const SUBSTEP = 0.02;
/** Mode numbers of the IMPULSE shader. */
const MODES = { directional: 0, attract: 1, repel: 2, swirl: 3 } as const;

/** CSS pixels from which the gas buffer may be smaller than the canvas on the screen. */
const SHRINK_FROM = 1_000_000;
/** Places in the pass list of the heat grid's clear, HEAT and SMOOTH. */
const HEAT_PASSES = [3, 5, 6];
const FALLEN_BYTES = FALLEN_INTS * 4;

/** The gas medium on the graphics card. Physics in gas.wgsl.ts. */
export class GpuGas {
  /** First GPU error or device loss. The caller then drops the GPU gas. */
  error: string | null = null;
  count = 0;

  private readonly params: GPUBuffer;
  private readonly view: GPUBuffer;
  private readonly mass: GPUBuffer;
  private readonly field: GPUBuffer;
  private readonly potential: GPUBuffer;
  private readonly heatGrid: GPUBuffer;
  private thermal: GPUBuffer | null = null;
  private passes: GPUComputePipeline[] = [];
  private parcels: GPUBuffer | null = null;
  private groups: GPUBindGroup[] = [];
  private steps = 0;
  private readonly due: GPUBuffer;
  private readonly kicks: GPUBuffer;
  private donorDue = 0;
  /** The card's counts per hole (MOVE), and the one buffer that brings them back without waiting. */
  private readonly fallen: GPUBuffer;
  private readonly fallenBack: GPUBuffer;
  private reading = false;
  /** The counts on their way back. */
  private returning = Promise.resolve();
  private loads = 0;
  private unit = 1;
  private readonly holePlaces = new Places(4);
  private readonly solidPlaces = new Places(MAX_MASSIVE_BODIES);
  private arrived: FallenGas[] = [];
  private pushed: GasPush[] = [];
  private recoil: GPUBindGroup | null = null;
  private ring: { id: number; flux: number } | null = null;
  private drawGroup: GPUBindGroup | null = null;
  /** The disk grid asked of the card: its buffers, and the last one that came back. */
  private grid: { frame: GPUBuffer; cells: GPUBuffer; back: GPUBuffer; side: number; bind?: GPUBindGroup } | null = null;
  private asking = false;
  /** Asked while a column was on its way: the latest such request goes next. */
  private next: [ColumnFrame, (() => void)?] | null = null;
  private column: Float32Array | null = null;
  private readonly kick: GPUBuffer;
  private kickGroup: GPUBindGroup | null = null;
  private light: GPUTexture | null = null;
  private lightGroup: GPUBindGroup | null = null;
  private context: GPUCanvasContext | null = null;

  /** Resolves when the browser takes the device away, after `error` says so. */
  readonly lost: Promise<void>;

  private constructor(
    private readonly device: GPUDevice,
    private readonly compute: GPUComputePipeline[],
    private readonly draw: GPURenderPipeline,
    private readonly tonemap: GPURenderPipeline,
    private readonly push: GPUComputePipeline,
    private readonly bin: GPUComputePipeline,
    private readonly canvas: HTMLCanvasElement | null,
    private readonly scale: number,
  ) {
    const buffer = (size: number, usage: number) => device.createBuffer({ size, usage });
    this.params = buffer(PARAMS_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.kicks = buffer(16 + 4 * KICKS, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.kick = buffer(48, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.view = buffer(336, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.due = buffer(4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.fallen = buffer(FALLEN_BYTES, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
    this.fallenBack = buffer(FALLEN_BYTES, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    this.mass = buffer(CELLS * 16, GPUBufferUsage.STORAGE);
    this.field = buffer(CELLS * 16, GPUBufferUsage.STORAGE);
    this.potential = buffer(CELLS * 8, GPUBufferUsage.STORAGE);
    this.heatGrid = buffer(CELLS * 8, GPUBufferUsage.STORAGE);
    device.addEventListener('uncapturederror', (e) => (this.error ||= (e as GPUUncapturedErrorEvent).error.message));
    this.lost = device.lost.then((info) => void (this.error ||= `device lost: ${info.message}`));
    this.context = canvas?.getContext('webgpu') ?? null;
    this.context?.configure({ device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: 'opaque' });
  }

  /** Null where WebGPU is missing or refuses the shaders. */
  static async create(canvas: HTMLCanvasElement | null = null, scale = 1): Promise<GpuGas | null> {
    try {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      const module = (code: string) => device.createShaderModule({ code });
      const compute = await Promise.all([CLEAR, DEPOSIT, FIELD, POTENTIAL, HEAT, SMOOTH, MOVE, GRAVITY, RECOIL].map((code) =>
        device.createComputePipelineAsync({ layout: 'auto', compute: { module: module(code) } })));
      const push = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: module(IMPULSE) } });
      const bin = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: module(COLUMN) } });
      const drawModule = module(DRAW);
      const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one' };
      const draw = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: drawModule },
        primitive: { topology: 'triangle-strip' },
        fragment: { module: drawModule, targets: [{ format: 'rgba16float', blend: { color: add, alpha: add } }] },
      });
      const tone = module(TONEMAP);
      const tonemap = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: tone },
        fragment: { module: tone, targets: [{ format: navigator.gpu.getPreferredCanvasFormat() }] },
      });
      const gas = new GpuGas(device, compute, draw, tonemap, push, bin, canvas, scale);
      // Without a surface to draw on, the old gas has to stay.
      if (!canvas || gas.context) return gas;
      gas.destroy();
      return null;
    } catch {
      return null;
    }
  }

  /** Parcels loaded since the last step: the grid does not know them yet. */
  private fresh = false;
  /** Some parcel loaded has a mass that counts: the rest is test gas. */
  private weighs = false;
  /** Gravity between the parcels: scene time, phases kicked so far and when each phase had its last. */
  private clock = 0;
  private kicked = 0;
  private readonly lastKick = new Array<number>(GRAVITY_PERIOD).fill(0);

  /** Replace all parcels. Layout: see seed.ts. Carried parcels bring their heat (readThermal). */
  load(data: Float32Array<ArrayBuffer>, heat = new Float32Array((data.length / GAS_STRIDE) * 4)): void {
    const count = data.length / GAS_STRIDE;
    if (count !== this.count) {
      this.parcels?.destroy();
      this.parcels = this.device.createBuffer({
        size: data.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      });
      this.count = count;
      this.thermal?.destroy();
      this.thermal = this.device.createBuffer({
        size: count * 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      });
      // The grid's bind group holds the parcel buffer just destroyed.
      if (this.grid) this.grid.bind = undefined;
      const bind = (pipeline: GPUComputePipeline | GPURenderPipeline, ...buffers: (GPUBuffer | null)[]) =>
        this.device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: buffers.flatMap((buffer, binding) => (buffer ? [{ binding, resource: { buffer } }] : [])),
        });
      const [clear, deposit, field, potential, heat, smooth, move, gravity, recoil] = this.compute;
      // Passes of a step, in order; the first three alone build the grid of a paused scene.
      this.passes = [clear, deposit, field, clear, potential, heat, smooth, move, gravity];
      this.groups = [
        bind(clear, this.mass),
        bind(deposit, this.mass, this.parcels, this.params),
        bind(field, this.mass, this.field, this.params),
        bind(clear, this.heatGrid),
        bind(potential, this.field, this.potential),
        bind(heat, this.field, this.parcels, this.params, this.thermal, this.heatGrid),
        bind(smooth, this.heatGrid, this.parcels, this.thermal),
        bind(move, this.potential, this.parcels, this.params, this.due, this.fallen),
        bind(gravity, this.parcels, this.params, this.kicks),
      ];
      this.recoil = bind(recoil, this.parcels, this.params, this.fallen);
      this.drawGroup = bind(this.draw, this.parcels, this.view, this.field, this.thermal);
      this.kickGroup = bind(this.push, this.parcels, this.kick);
    }
    this.device.queue.writeBuffer(this.parcels!, 0, data);
    // New gas has no history: nothing of it was squeezed yet.
    this.device.queue.writeBuffer(this.thermal!, 0, heat);
    this.fresh = true;
    // Counts of the gas before are void.
    let total = 0;
    for (let i = 7; i < data.length; i += GAS_STRIDE) total += Math.abs(data[i]);
    this.unit = total / count / 1024 || 1;
    this.clock = this.kicked = 0;
    this.lastKick.fill(0);
    this.weighs = data.some((m, i) => i % GAS_STRIDE === 7 && m > 0);
    this.loads++;
    this.holePlaces.clear();
    this.solidPlaces.clear();
    this.arrived = [];
    this.pushed = [];
    this.column = null;
    this.next = null;
    this.device.queue.writeBuffer(this.fallen, 0, new Int32Array(FALLEN_BYTES / 4));
    this.ring = null;
  }

  /** Choose the phases that this step kicks; returns the invocations of the gravity pass. */
  private writeKicks(dt: number): number {
    const count = Math.min(KICKS, Math.max(1, Math.round(dt / KICK_DT)));
    const per = Math.ceil(this.count / GRAVITY_PERIOD);
    const data = new ArrayBuffer(16 + 4 * KICKS);
    new Uint32Array(data).set([this.kicked, count, per]);
    const lags = new Float32Array(data, 16);
    this.clock += dt;
    for (let b = 0; b < count; b++) {
      const phase = this.kicked++ % GRAVITY_PERIOD;
      lags[b] = this.clock - this.lastKick[phase];
      this.lastKick[phase] = this.clock;
    }
    this.device.queue.writeBuffer(this.kicks, 0, data);
    return count * per;
  }

  /** Advance by dt. Hole states are those at the end of the interval. */
  step(holes: readonly GasHole[], dt: number, model: GasModel = { newtonian: false, viscosity: 0 },
    solids: readonly GasBody[] = []): void {
    // A paused scene does not move, but new parcels still need their density to be drawn.
    if (!this.parcels || (dt <= 0 && !this.fresh)) return;
    const data = new ArrayBuffer(PARAMS_BYTES);
    const f = new Float32Array(data);
    const u = new Uint32Array(data);
    holes.slice(0, 4).forEach((h, i) => {
      f.set([h.x, h.y, h.z, h.mass], i * 4);
      f.set([h.vx, h.vy, h.vz, h.rs], 16 + i * 4);
    });
    f[32] = dt;
    u[33] = Math.min(8, Math.max(1, Math.ceil(dt / SUBSTEP)));
    u[34] = Math.min(4, holes.length);
    u[35] = this.count;
    // Brought back when the buffer is free; until then the card goes on counting, so nothing is lost.
    const read = !this.reading && dt > 0;
    f.set([read ? 1 : 0, model.newtonian ? 1 : 0, FULL / this.count, model.pressure ?? 1], 36);
    holes.slice(0, 4).forEach((h, i) => f.set(h.disk ?? [0, 1, 0, 8], 40 + i * 4));
    holes.slice(0, 4).forEach((h, i) => { f[68 + 8 * MAX_MASSIVE_BODIES + i] = h.viscosity ?? model.viscosity; });
    f[56] = !model.feed ? 0 : model.ringSupply && holes.length === 2 ? 2 : 1;
    f[58] = model.ringSupply ?? 0;
    u[57] = this.steps++;
    const soft = model.softening ?? 0;
    f[59] = soft * soft;
    const bodies = solids.slice(0, MAX_MASSIVE_BODIES);
    bodies.forEach((b, i) => {
      f.set([b.x, b.y, b.z, b.mass], 60 + i * 4);
      f.set([b.vx, b.vy, b.vz, b.radius], 60 + (MAX_MASSIVE_BODIES + i) * 4);
    });
    u[60 + 8 * MAX_MASSIVE_BODIES] = bodies.length;
    f[61 + 8 * MAX_MASSIVE_BODIES] = this.unit;
    f[62 + 8 * MAX_MASSIVE_BODIES] = model.G ?? 0;
    u.set(this.holePlaces.take(holes.slice(0, 4).map((h) => h.id ?? 0)), 64 + 8 * MAX_MASSIVE_BODIES);
    u.set(this.solidPlaces.take(bodies.map((b) => b.id ?? 0)), 72 + 8 * MAX_MASSIVE_BODIES);
    this.device.queue.writeBuffer(this.params, 0, data);
    // The donor's rate, whole parcels at a time (ringSupply.law.test.ts).
    this.donorDue = model.feed && holes.length ? this.donorDue + DONOR_RATE * this.count * dt : 0;
    const returned = Math.floor(this.donorDue);
    this.donorDue -= returned;
    this.device.queue.writeBuffer(this.due, 0, new Int32Array([returned]));
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    // The last pass takes a phase per KICK_DT of the step, and none where no gas weighs.
    const items = [CELLS * 4, this.count, CELLS, CELLS * 2, CELLS, this.count, this.count, this.count, this.weighs && model.G && dt > 0 ? this.writeKicks(dt) : 0];
    const passes = dt > 0 ? this.passes : this.passes.slice(0, 3);
    this.fresh = false;
    // Heat is slow against a step: its three passes run in one step of HEAT_EVERY, as on the CPU.
    const heating = this.steps % HEAT_EVERY === 1;
    passes.forEach((pipeline, i) => {
      if (!heating && HEAT_PASSES.includes(i)) return;
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.groups[i]);
      pass.dispatchWorkgroups(Math.ceil(items[i] / 64));
    });
    // Gas with mass pushes the bodies back (RECOIL).
    if (this.weighs && dt > 0) {
      pass.setPipeline(this.compute[8]);
      pass.setBindGroup(0, this.recoil);
      pass.dispatchWorkgroups(Math.ceil(this.count / 4096), u[34] + bodies.length);
    }
    pass.end();
    if (read) this.copyCounts(encoder);
    this.device.queue.submit([encoder.finish()]);
    // The ring is counted for a lone hole only: its id names the measurement.
    const lone = holes.length === 1 ? holes[0].id ?? 0 : null;
    if (read) this.returning = this.bringBack(this.holePlaces.ids(), this.solidPlaces.ids(), this.loads, lone);
  }

  private copyCounts(encoder: GPUCommandEncoder): void {
    encoder.copyBufferToBuffer(this.fallen, 0, this.fallenBack, 0, FALLEN_BYTES);
    encoder.clearBuffer(this.fallen);
  }

  /** Bring back every count still on the card, before a load() voids them. No step meanwhile. */
  settle(): Promise<void> {
    // Chained at once: a second call waits for the map of the first, and no step reads meanwhile.
    const before = this.returning;
    this.reading = true;
    return (this.returning = before.then(() => {
      const encoder = this.device.createCommandEncoder();
      this.copyCounts(encoder);
      this.device.queue.submit([encoder.finish()]);
      return this.bringBack(this.holePlaces.ids(), this.solidPlaces.ids(), this.loads, null);
    }));
  }

  private async bringBack(holes: readonly number[], solids: readonly number[], loads: number, lone: number | null): Promise<void> {
    this.reading = true;
    try {
      await this.fallenBack.mapAsync(GPUMapMode.READ);
      const n = new Int32Array(this.fallenBack.getMappedRange());
      if (loads === this.loads) {
        this.arrived.push(...decodeFallen(n, this.unit, holes, solids));
        this.pushed.push(...decodePush(n, this.unit * 1024 * this.count / PUSH_COUNTS_PER_GAS, holes, solids));
        if (lone !== null) this.ring = { id: lone, flux: n[20] * this.unit };
      }
      this.fallenBack.unmap();
      this.reading = false;
    } catch {
      // The device is gone, and the gas with it.
    }
  }

  /** The counts that have come back since the last call. */
  takePush(): GasPush[] {
    return this.pushed.splice(0);
  }

  takeFallen(): FallenGas[] {
    return this.arrived.splice(0);
  }

  /** The ring of a lone hole that has come back since the last call (MOVE), else null. */
  takeRing(): { id: number; flux: number } | null {
    const ring = this.ring;
    this.ring = null;
    return ring;
  }

  /**
   * Ask for the column mass of the gas in `frame`. It comes back a few frames later, without a wait;
   * while one is on its way, the latest request waits for it. `arrived` runs when one is there.
   */
  askColumn(frame: ColumnFrame, arrived?: () => void): void {
    if (!this.parcels) return;
    if (this.asking) {
      this.next = [frame, arrived];
      return;
    }
    const { side } = frame, size = side * side * 4;
    if (this.grid?.side !== side) {
      const buffer = (bytes: number, usage: number) => this.device.createBuffer({ size: bytes, usage });
      this.grid = {
        side,
        frame: buffer(80, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST),
        cells: buffer(size, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST),
        back: buffer(size, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST),
      };
    }
    const { grid } = this;
    this.device.queue.writeBuffer(grid.frame, 0, packFrame(frame, this.unit, this.count));
    const encoder = this.device.createCommandEncoder();
    encoder.clearBuffer(grid.cells);
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.bin);
    pass.setBindGroup(0, (grid.bind ??= this.device.createBindGroup({
      layout: this.bin.getBindGroupLayout(0),
      entries: [this.parcels, grid.frame, grid.cells].map((buffer, binding) => ({ binding, resource: { buffer: buffer! } })),
    })));
    pass.dispatchWorkgroups(Math.ceil(this.count / 64));
    pass.end();
    encoder.copyBufferToBuffer(grid.cells, 0, grid.back, 0, size);
    this.device.queue.submit([encoder.finish()]);
    this.asking = true;
    const { loads, unit } = this;
    void grid.back.mapAsync(GPUMapMode.READ).then(() => {
      if (loads === this.loads) this.column = Float32Array.from(new Uint32Array(grid.back.getMappedRange()), (n) => n * unit);
      grid.back.unmap();
      this.asking = false;
      arrived?.();
      const next = this.next;
      this.next = null;
      if (next) this.askColumn(...next);
    }, () => { /* The device is gone, and the gas with it. */ });
  }

  /** The last column that came back for the gas as it is now loaded, or null. */
  takeColumn(): Float32Array | null {
    return this.column;
  }

  /** The user's push, at once: a paused scene takes it too. */
  impulse(p: ImpulseParams): void {
    if (!this.parcels) return;
    const unit = (x = 0, y = 0, z = 0): [number, number, number] => {
      const length = Math.hypot(x, y, z) || 1;
      return [x / length, y / length, z / length];
    };
    this.device.queue.writeBuffer(this.kick, 0, new Float32Array([p.x, p.y, p.z, p.radius,
      ...unit(p.dirX, p.dirY, p.dirZ), p.strength, ...unit(p.axisX, p.axisY ?? 1, p.axisZ), MODES[p.mode]]));
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.push);
    pass.setBindGroup(0, this.kickGroup!);
    pass.dispatchWorkgroups(Math.ceil(this.count / 64));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  /** Draw on the canvas at its CSS size, or on a large screen at `scale` of it, stretched back. */
  render(view: GasView, holes: readonly GasHole[]): void {
    const canvas = this.canvas;
    if (!canvas || !this.context || !this.drawGroup) return;
    const shownWidth = Math.max(1, canvas.clientWidth), shownHeight = Math.max(1, canvas.clientHeight);
    // A small screen has few pixels to fill, and there the stretch is seen as grain.
    const scale = shownWidth * shownHeight >= SHRINK_FROM ? this.scale : 1;
    const width = Math.ceil(shownWidth * scale), height = Math.ceil(shownHeight * scale);
    if (!this.light || canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      this.light?.destroy();
      this.light = this.device.createTexture({
        size: [width, height], format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.lightGroup = this.device.createBindGroup({
        layout: this.tonemap.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: this.light.createView() }],
      });
    }
    const f = new Float32Array(84);
    f.set(view.viewProjection, 0);
    f.set([view.camera.x, view.camera.y, view.camera.z, Math.min(4, holes.length)], 16);
    holes.slice(0, 4).forEach((h, i) => f.set([h.x, h.y, h.z, h.rs], 20 + i * 4));
    // Fewer parcels than the full count: wider points over the same screen area (Price 2007, nu = 2).
    const smoothing = Math.sqrt(FULL / Math.min(FULL, Math.max(FEWEST, this.count)));
    const half = 1.6 * view.size * smoothing;
    f.set([(2 * half) / shownWidth, (2 * half) / shownHeight, 45000 * view.brightness / this.count / smoothing ** 2,
      shownWidth / shownHeight], 36);
    f[40] = 40;
    f[41] = Math.min(8, view.occluders.length);
    f[42] = view.temperature;
    f[43] = view.doppler;
    view.occluders.slice(0, 8).forEach((o, i) => f.set([o.x, o.y, o.z, o.r], 44 + i * 4));
    const disk = view.disk; // absent: no ray-traced disk to leave the gas to
    f.set([disk?.slab.x ?? 0, disk?.slab.y ?? 1, disk?.slab.z ?? 0, disk?.slab.w ?? 0, disk?.sheet.x ?? 1, disk?.sheet.y ?? 0], 76);
    this.device.queue.writeBuffer(this.view, 0, f);
    const encoder = this.device.createCommandEncoder();
    const attachment = (target: GPUTextureView): GPURenderPassDescriptor => ({
      colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
    });
    const gas = encoder.beginRenderPass(attachment(this.light.createView()));
    gas.setPipeline(this.draw);
    gas.setBindGroup(0, this.drawGroup);
    gas.draw(4, this.count);
    gas.end();
    const out = encoder.beginRenderPass(attachment(this.context.getCurrentTexture().createView()));
    out.setPipeline(this.tonemap);
    out.setBindGroup(0, this.lightGroup!);
    out.draw(3);
    out.end();
    this.device.queue.submit([encoder.finish()]);
  }

  /** The shown temperature factor of each parcel (HEAT). For checks, not for the frame loop. */
  async readHeat(): Promise<number[]> {
    const all = await this.readThermal();
    return Array.from({ length: this.count }, (_, i) => 1 + all[4 * i + 2]);
  }

  /** The heat history of each parcel, as load() takes it. */
  readThermal(): Promise<Float32Array<ArrayBuffer>> {
    return this.readBuffer(this.thermal!, this.count * 16);
  }

  /** Copy the parcels back. Once per thrown hole and for checks, not for the frame loop. */
  read(): Promise<Float32Array<ArrayBuffer>> {
    return this.readBuffer(this.parcels!, this.count * GAS_STRIDE * 4);
  }

  private async readBuffer(source: GPUBuffer, size: number): Promise<Float32Array<ArrayBuffer>> {
    const staging = this.device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(source, 0, staging, 0, size);
    this.device.queue.submit([encoder.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(staging.getMappedRange().slice(0));
    staging.destroy();
    return out;
  }

  destroy(): void {
    this.device.destroy();
  }
}
