/** The owner's Flow Music playlist "hit", in its order:
 * https://www.flowmusic.app/playlist/87163591-bcc4-44b1-b75e-fdc5f820a0d4 */
const CLIPS = 'https://media.flowmusic.app/clips/';

export const TRACKS = [
  ['4264897c-030b-4a17-9ab1-8ded760db3c9', 'Останній Поріг'],
  ['bd6a6c9c-fae8-475d-aad4-08b1e6400235', 'Срібна Отрута'],
  ['b9094ecd-6dc7-4d2a-9653-87e0312bd856', 'Антрацит (Rhythmic Edit)'],
  ['49a64a21-499e-4151-bc60-d6be1e0575c4', 'Тече ріка'],
  ['91318288-6ff8-49c7-8314-c3d885477eb6', 'Cosmic Horizon (lyric instrumental)'],
  ['d348a5c0-c0aa-44f2-9c02-6b3d7c5f3742', 'Останній Поріг'],
  ['85219d89-1196-4fc3-87d7-3da2ad1e531e', 'Teche Rika'],
].map(([id, title]) => ({ url: `${CLIPS}${id}.m4a`, title }));

/** Cosmic Horizon plays first. */
export const DEFAULT_TRACK = 4;

/** Quiet and muffled, as if heard through the hull. */
export const DEFAULT_VOLUME = 0.25;
export const DEFAULT_MUFFLE = 0.7;
