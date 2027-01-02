import type { PhysicsEngine } from './engine.ts';
import type { MassiveBody, PhysicsConfig, TidalField } from './types.ts';

/**
 * What the picture reads after a physics step. Writes to a body, a setting, the last merger or a
 * density do not compile (view.test.ts). The types do not cover the parcel arrays, which stay
 * writable, or jetPower, which keeps its own inflow cache.
 */
export type PhysicsView = Readonly<
  Pick<PhysicsEngine, 'simTime' | 'frameLag' | 'gasLag' | 'particles' | 'jetPower'>
> & {
  readonly bodies: readonly Readonly<MassiveBody>[];
  readonly config: Readonly<PhysicsConfig>;
  readonly lastMerger: Readonly<NonNullable<PhysicsEngine['lastMerger']>> | null;
  readonly donorDensity: ReadonlyMap<number, number>;
  tidalField(star: Readonly<MassiveBody>): Readonly<Pick<TidalField, 'x' | 'y' | 'z' | 'stretch'>> | null;
};
