/** The owner's own public songs from Flow Music. The first one plays by default. */
const CLIPS = 'https://media.flowmusic.app/clips/';

export const TRACKS = [
  ['91318288-6ff8-49c7-8314-c3d885477eb6', 'Cosmic Horizon'],
  ['49a64a21-499e-4151-bc60-d6be1e0575c4', 'Тече ріка'],
  ['85219d89-1196-4fc3-87d7-3da2ad1e531e', 'Teche Rika'],
  ['4264897c-030b-4a17-9ab1-8ded760db3c9', 'Останній Поріг'],
  ['372b5c1c-5572-405a-910a-95eb42079a0c', 'Beyond the Abyss'],
  ['7353351d-b96d-4374-b642-40ca3dbb3eb2', 'Cold Flame'],
  ['2c106e15-345e-445c-94c8-4ebc67f52fbd', 'Епіцентр'],
  ['b9094ecd-6dc7-4d2a-9653-87e0312bd856', 'Антрацит'],
  ['56dddd67-eb16-4890-beea-bb3952050aba', 'Frozen Echoes'],
  ['8fee9f9f-f600-4061-a74d-bcb04d04585e', 'Cry of Frost'],
].map(([id, title]) => ({ url: `${CLIPS}${id}.m4a`, title }));

/** Quiet and muffled, as if heard through the hull. */
export const DEFAULT_VOLUME = 0.25;
export const DEFAULT_MUFFLE = 0.7;
