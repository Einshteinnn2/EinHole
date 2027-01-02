import type { PhysicsEngine } from './engine.ts';
import type { MassiveBody, PhysicsConfig, TidalField } from './types.ts';

/**
 * What the picture reads after a physics step. Direct writes to a body's fields, a setting, the
 * last merger or a density do not compile (view.test.ts). The types are shallow: they do not stop
 * a write through an alias, into the parcel pool, or jetPower keeping its own inflow cache.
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
