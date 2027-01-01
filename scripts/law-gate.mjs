// Which changed files still need a sourced law test.
const governed = /^src\/(physics|scenes|render)\//;
// Screenshots can prove these unchanged. They shoot the WebGPU gas only once, so gas/ stays blocked.
const onScreen = /^src\/render\/(?!gas\/)(?!.*\.fixture\.ts$)/;
// A change of the comparison, the build or the dependencies cannot be judged by them.
const judge = /^(scripts\/|vite\.config\.|package(-lock)?\.json$)/;

export async function lawGate(changed, laws, samePixels) {
  const files = changed.filter((file) => governed.test(file) && !file.endsWith('.test.ts'));
  if (!files.length || laws.length) return [];
  const provable = files.every((file) => onScreen.test(file)) && !changed.some((file) => judge.test(file));
  if (provable && await samePixels()) return [];
  return files;
}
