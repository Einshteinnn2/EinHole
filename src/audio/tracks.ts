/** The owner's Flow Music playlist "instrumental", in its order; the first one plays by default.
 * Equal titles carry their length or, when that is equal too, the creation date:
 * https://www.flowmusic.app/playlist/b0c09f34-eb19-460f-a3bb-153c633a0263 */
const CLIPS = 'https://media.flowmusic.app/clips/';

export const TRACKS = [
  ['5fb00a40-16fc-40e3-b6ee-471dcdbff307', 'Blackened Monolith (25.12)'],
  ['2568351f-176b-45db-b246-ae84827fb61b', 'Cosmic Abyss (0:40)'],
  ['401a9265-89d5-4d36-b92c-b92f832aff0d', 'Cosmic Depths'],
  ['618fcaec-79cb-4990-ae0e-f91afbfd1139', 'Cosmic Decay'],
  ['2a786f97-f538-4abc-a78e-ee2fe7313aee', 'Cosmic Abyss (3:46)'],
  ['5e1bdade-2f9c-48b0-8381-4e0f0a5e8f1f', 'Cosmic Void'],
  ['65e6b435-e26f-4e75-9d7a-00964d2cbe63', 'Blackened Monolith (Bass Boost)'],
  ['2313ecf7-73fe-4931-a67a-c7712dfe9401', 'Blackened Monolith (27.12)'],
].map(([id, title]) => ({ url: `${CLIPS}${id}.m4a`, title }));

/** Quiet and muffled, as if heard through the hull. */
export const DEFAULT_VOLUME = 0.25;
export const DEFAULT_MUFFLE = 0.7;
