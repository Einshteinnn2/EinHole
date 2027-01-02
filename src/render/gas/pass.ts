import type { PhysicsEngine } from '../../physics/engine.ts';
import type { ColumnFrame } from './column.ts';
import { GasLayer } from './gasLayer.ts';
import type { GasHole, GasView } from './gpuGas.ts';

/** The gas of the graphics card, as the picture asks for it. */
export interface DiskGas {
  /** The disk grid of the card's gas, or null where the CPU parcels are the gas. */
  column(frame: ColumnFrame, ask: boolean): Float32Array | null;
  /** Advances and draws the card's gas; true when it is this frame's disk gas. */
  draw(view: GasView, drawnHoles: readonly GasHole[]): boolean;
  dispose(): void;
}

/** The gas step is a calculation: it writes into the engine. The renderer gets only DiskGas. */
export function cardGas(engine: PhysicsEngine, scene: HTMLCanvasElement): DiskGas {
  const layer = new GasLayer(scene);
  return {
    column: (frame, ask) => layer.column(engine, frame, ask),
    draw: (view, drawnHoles) => layer.frame(engine, view, drawnHoles),
    dispose: () => layer.dispose(),
  };
}
