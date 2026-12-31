import { describe, expect, it } from 'vitest';
import { AFTER_INPUT, FrameGate } from './frameGate.ts';

const settle = (gate: FrameGate) => { for (let i = 0; i <= AFTER_INPUT; i++) gate.shouldDraw(true, [1, 2]); };

describe('FrameGate', () => {
  it('draws every frame while the scene runs', () => {
    const gate = new FrameGate();
    for (let i = 0; i < 5; i++) expect(gate.shouldDraw(false, [1, 2])).toBe(true);
  });

  it('stops on a still paused scene', () => {
    const gate = new FrameGate();
    settle(gate);
    expect(gate.shouldDraw(true, [1, 2])).toBe(false);
  });

  it('draws again after a user action or a moving camera', () => {
    const gate = new FrameGate();
    settle(gate);
    gate.invalidate();
    expect(gate.shouldDraw(true, [1, 2])).toBe(true);
    settle(gate);
    expect(gate.shouldDraw(true, [1, 2.001])).toBe(true);
  });
});
