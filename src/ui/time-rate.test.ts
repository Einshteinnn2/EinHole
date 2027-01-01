import { describe, expect, it } from 'vitest';
import { TimeRate } from './time-rate';

/** Telemetry reads every 200 ms; the scene really runs `real` times as fast as the wall clock. */
function run(rate: TimeRate, real: number, chosen: number, from: number, ms: number, paused = false): string {
  let label = '';
  for (let t = from; t <= from + ms; t += 200) label = rate.read((t / 1000) * real, t, chosen, paused);
  return label;
}

describe('the true speed of time', () => {
  it('stays quiet when the scene keeps up', () => {
    expect(run(new TimeRate(), 9.5, 10, 0, 2000)).toBe('');
  });

  it('names the reached and the chosen speed when the scene lags', () => {
    expect(run(new TimeRate(), 3, 10, 0, 1200)).toBe('3× із 10×');
  });

  it('holds a speed only after three slow seconds in a row', () => {
    const rate = new TimeRate();
    run(rate, 3, 10, 0, 2000);
    expect(rate.held).toBeNull();
    run(rate, 3, 10, 2200, 800);
    expect(rate.held).toBeCloseTo(3);
  });

  it('says nothing on pause and starts over after a change of speed', () => {
    const rate = new TimeRate();
    run(rate, 3, 10, 0, 1200);
    expect(run(rate, 3, 10, 1400, 200, true)).toBe('');
    run(rate, 3, 10, 1800, 1200);
    expect(run(rate, 3, 5, 3200, 0)).toBe('');
  });
});
