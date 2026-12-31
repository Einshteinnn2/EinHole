import { describe, expect, it } from 'vitest';
import { lawGate } from './law-gate.mjs';

const same = async () => true;
const differs = async () => false;
const never = async () => { throw new Error('pixels must not be compared'); };

describe('law gate', () => {
  it('passes a governed change that comes with a law test', async () => {
    expect(await lawGate(['src/physics/a.ts'], ['src/physics/a.law.test.ts'], never)).toEqual([]);
  });
  it('blocks physics and scenes even when the picture is the same', async () => {
    for (const file of ['src/physics/a.ts', 'src/scenes/b.ts']) {
      expect(await lawGate([file], [], same)).toEqual([file]);
    }
  });
  it('blocks the WebGPU gas, which the comparison cannot see', async () => {
    expect(await lawGate(['src/render/gas/c.ts'], [], same)).toEqual(['src/render/gas/c.ts']);
  });
  it('passes a render change only when every pixel is the same', async () => {
    expect(await lawGate(['src/render/pipeline.ts'], [], same)).toEqual([]);
    expect(await lawGate(['src/render/pipeline.ts'], [], differs)).toEqual(['src/render/pipeline.ts']);
  });
  it('blocks a mixed change without comparing', async () => {
    const files = ['src/render/pipeline.ts', 'src/physics/a.ts'];
    expect(await lawGate(files, [], never)).toEqual(files);
  });
  it('ignores tests and files outside the governed folders', async () => {
    expect(await lawGate(['src/main.ts', 'src/render/x.test.ts'], [], never)).toEqual([]);
  });
});
