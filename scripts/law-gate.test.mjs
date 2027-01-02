import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { lawGate, partViews, views } from './law-gate.mjs';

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
  it('refuses the pixel path when the change edits its own judge or the dependencies', async () => {
    for (const file of ['scripts/check-pixels.mjs', 'vite.config.ts', 'package.json', 'package-lock.json']) {
      expect(await lawGate(['src/render/pipeline.ts', file], [], never)).toEqual(['src/render/pipeline.ts']);
    }
  });
  it('blocks shader fixtures, which the law tests run on and no picture shows', async () => {
    expect(await lawGate(['src/render/shader.fixture.ts'], [], same)).toEqual(['src/render/shader.fixture.ts']);
  });
  it('ignores tests and files outside the governed folders', async () => {
    expect(await lawGate(['src/main.ts', 'src/render/x.test.ts'], [], never)).toEqual([]);
  });
  it('has one CI job for each view of the comparison', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
    const jobs = Object.entries(scripts).filter(([name]) => name.startsWith('check:laws'));
    expect(jobs.flatMap(([, command]) => partViews(command.split(' ')))).toEqual(views);
    expect(() => partViews(['--part=1/2'])).toThrow('parts');
    expect(() => partViews(['--part=4/3'])).toThrow('parts');
  });
});
