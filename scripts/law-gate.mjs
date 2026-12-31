// Which changed files still need a sourced law test.
const governed = /^src\/(physics|scenes|render)\//;
// A screenshot can prove these unchanged. It cannot see the WebGPU gas.
const onScreen = /^src\/render\/(?!gas\/)/;

export async function lawGate(changed, laws, samePixels) {
  const files = changed.filter((file) => governed.test(file) && !file.endsWith('.test.ts'));
  if (!files.length || laws.length) return [];
  if (files.every((file) => onScreen.test(file)) && await samePixels()) return [];
  return files;
}
