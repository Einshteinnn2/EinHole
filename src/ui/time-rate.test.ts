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

  it('ends the slider after three slow seconds at a picked speed', () => {
    const rate = new TimeRate();
    rate.pick(10);
    run(rate, 3, 10, 0, 2000);
    expect(rate.end).toBeNull();
    run(rate, 3, 10, 2200, 800);
    expect(rate.end).toBe(3);
  });

  it('leaves a speed that a scene or a new body set', () => {
    const rate = new TimeRate();
    rate.pick(2);
    run(rate, 3, 10, 0, 3000);
    expect(rate.end).toBeNull();
  });

  it('ends it once where the device is always a fixed part behind', () => {
    const rate = new TimeRate();
    rate.pick(10);
    run(rate, 7.5, 10, 0, 3000);
    expect(rate.end).toBe(7.5);
    for (let t = 3200; t <= 12_000; t += 200) {
      rate.read((t / 1000) * 5.6, t, 7.5, false);
      expect(rate.end).toBeNull();
    }
  });

  it('says nothing on pause and starts over after a change of speed', () => {
    const rate = new TimeRate();
    run(rate, 3, 10, 0, 1200);
    expect(run(rate, 3, 10, 1400, 200, true)).toBe('');
    run(rate, 3, 10, 1800, 1200);
    expect(run(rate, 3, 5, 3200, 0)).toBe('');
  });
});
