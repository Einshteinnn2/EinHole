import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MusicPlayer } from './music.ts';
import { TRACKS } from './tracks.ts';

/** A media element whose play() stays pending until the test settles it. */
class FakeAudio extends EventTarget {
  static last: FakeAudio;
  static slow = false;
  paused = true;
  ended = false;
  src = '';
  crossOrigin = '';
  loop = false;
  volume = 1;
  currentTime = 0;
  duration = Number.NaN;
  private abort: (() => void) | null = null;

  constructor() {
    super();
    FakeAudio.last = this;
  }

  play(): Promise<void> {
    this.paused = false;
    if (!FakeAudio.slow) return Promise.resolve();
    return new Promise((_, reject) => { this.abort = () => reject(new Error('AbortError')); });
  }

  pause(): void {
    this.paused = true;
    this.abort?.();
    this.abort = null;
  }
}

const node = () => ({ connect: (next: unknown) => next, disconnect() {}, gain: { value: 0 }, frequency: { value: 0 } });
class FakeContext {
  state = 'running';
  destination = {};
  createBiquadFilter = node;
  createGain = node;
  createMediaElementSource = node;
  createAnalyser = () => ({ ...node(), fftSize: 0, getByteTimeDomainData: (data: Uint8Array) => data.fill(192) });
}

const ORDER = [3, 0, 7, 1, 2, 5, 4, 6];

describe('music with the scene', () => {
  let music: MusicPlayer;

  beforeEach(() => {
    FakeAudio.slow = false;
    vi.stubGlobal('Audio', FakeAudio);
    vi.stubGlobal('window', { AudioContext: FakeContext });
    music = new MusicPlayer(ORDER);
  });

  it('lists the playlist "instrumental" in its order', () => {
    expect(TRACKS.map((t) => `${t.url.slice(-40, -32)} ${t.title}`)).toEqual([
      '5fb00a40 Blackened Monolith (25.12)',
      '2568351f Cosmic Abyss (0:40)',
      '401a9265 Cosmic Depths',
      '618fcaec Cosmic Decay',
      '2a786f97 Cosmic Abyss (3:46)',
      '5e1bdade Cosmic Void',
      '65e6b435 Blackened Monolith (Bass Boost)',
      '2313ecf7 Blackened Monolith (27.12)',
    ]);
  });

  const now = () => TRACKS.findIndex((t) => t.url === FakeAudio.last.src);
  const end = (times: number) => Array.from({ length: times }, () => {
    FakeAudio.last.dispatchEvent(new Event('ended'));
    return now();
  });

  it('plays in the shuffled order: every song once, then round again', async () => {
    await music.start();
    expect([now(), ...end(8)]).toEqual([...ORDER, ORDER[0]]);
  });

  it('a song chosen ahead of its turn is not played twice and drops none', async () => {
    await music.start();
    end(1);
    music.loadTrack(5);
    expect(end(5)).toEqual([7, 1, 2, 4, 6]);
  });

  it('a song chosen again does not move the unplayed ones', async () => {
    await music.start();
    end(1);
    music.loadTrack(3);
    expect(end(6)).toEqual([7, 1, 2, 5, 4, 6]);
  });

  it('goes quiet while the scene is paused and returns with it', async () => {
    await music.start();
    music.hold(true);
    expect(FakeAudio.last.paused).toBe(true);
    expect(music.on).toBe(false);
    music.hold(false);
    expect(FakeAudio.last.paused).toBe(false);
  });

  it('stays off after the user turned it off', async () => {
    await music.start();
    music.stop();
    music.hold(true);
    music.hold(false);
    expect(FakeAudio.last.paused).toBe(true);
    expect(music.on).toBe(false);
  });

  it('can be turned on by hand while the scene is paused', async () => {
    music.hold(true);
    await music.start();
    expect(music.on).toBe(true);
    expect(FakeAudio.last.paused).toBe(false);
  });

  it('can be turned off while the song is still loading', async () => {
    FakeAudio.slow = true;
    const loading = music.start();
    expect(music.on).toBe(true);
    music.stop();
    await expect(loading).resolves.toBeUndefined();
    expect(music.on).toBe(false);
    expect(FakeAudio.last.paused).toBe(true);
  });

  it('pausing the scene during loading is no failure', async () => {
    FakeAudio.slow = true;
    const loading = music.start();
    music.hold(true);
    await expect(loading).resolves.toBeUndefined();
    FakeAudio.slow = false;
    music.hold(false);
    expect(FakeAudio.last.paused).toBe(false);
  });

  it('seeks only inside a track whose length is known', async () => {
    await music.start();
    music.seek(30);
    expect([music.duration, music.position]).toEqual([0, 0]);
    FakeAudio.last.duration = 100;
    music.seek(30);
    expect(music.position).toBe(30);
    music.seek(500);
    expect(music.position).toBe(100);
  });

  it('reports the loudness of the signal and silence when stopped', async () => {
    expect(music.level()).toBe(0);
    await music.start();
    expect(music.level()).toBeCloseTo(0.5);
    music.stop();
    expect(music.level()).toBe(0);
  });

  it('notices a pause from outside the page', async () => {
    await music.start();
    FakeAudio.last.pause();
    FakeAudio.last.dispatchEvent(new Event('pause'));
    expect(music.on).toBe(false);
  });

  it('follows a resume from outside the page', async () => {
    await music.start();
    FakeAudio.last.pause();
    FakeAudio.last.dispatchEvent(new Event('pause'));
    void FakeAudio.last.play();
    FakeAudio.last.dispatchEvent(new Event('play'));
    expect(music.on).toBe(true);
    music.hold(true);
    expect(FakeAudio.last.paused).toBe(true);
    void FakeAudio.last.play();
    FakeAudio.last.dispatchEvent(new Event('play'));
    expect(FakeAudio.last.paused).toBe(true);
  });
});
