import { DEFAULT_MUFFLE, DEFAULT_VOLUME, TRACKS } from './tracks.ts';

/** The built-in playlist: quiet, muffled, silent while the scene is paused. */
export class MusicPlayer {
  /** `order` is the turn of every track: the first plays first, then round again. */
  private readonly order: number[];
  constructor(order: number[]) {
    this.order = [...order];
  }
  private ctx: AudioContext | null = null;
  private active = false;
  private audioEl: HTMLAudioElement | null = null;
  private mediaNode: MediaElementAudioSourceNode | null = null;
  /** The loaded song's place in the playlist; -1 before the first load. */
  track = -1;
  onTrackChange: (() => void) | null = null;
  private filter: BiquadFilterNode | null = null;
  private gain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private samples = new Uint8Array(0);
  onTimeChange: (() => void) | null = null;
  private volume = DEFAULT_VOLUME;
  private wanted = false;
  private held = false;
  /** Numbers each start and stop, so a superseded play() is not an error. */
  private attempt = 0;
  onStateChange: (() => void) | null = null;

  /** The user turned the music on and the scene does not hold it. */
  get on(): boolean {
    return this.wanted && !this.held;
  }

  private element(): HTMLAudioElement {
    if (!this.audioEl) {
      this.audioEl = new Audio();
      this.audioEl.crossOrigin = 'anonymous';
      for (const type of ['timeupdate', 'durationchange', 'emptied']) this.audioEl.addEventListener(type, () => this.onTimeChange?.());
      this.audioEl.addEventListener('ended', () => {
        this.loadTrack(this.order[(this.order.indexOf(this.track) + 1) % this.order.length]);
        void this.audioEl?.play();
      });
      // A pause from outside the page: headphones, a call, the media notification.
      this.audioEl.addEventListener('pause', () => {
        if (this.audioEl?.paused && !this.audioEl.ended && !this.held) this.wanted = false;
        this.onStateChange?.();
      });
      // And the resume. A paused scene stays silent.
      this.audioEl.addEventListener('play', () => {
        if (!this.audioEl || this.audioEl.paused) return;
        if (this.held) this.audioEl.pause();
        else { this.wanted = true; this.active = true; }
        this.onStateChange?.();
      });
    }
    return this.audioEl;
  }

  loadTrack(index: number): void {
    // A song chosen out of turn takes the turn after the current one: none is skipped or heard twice.
    const from = this.order.indexOf(index);
    const current = this.order.indexOf(this.track);
    if (index !== this.track) {
      this.order.splice(from, 1);
      this.order.splice(from < current ? current : current + 1, 0, index);
    }
    this.track = index;
    const el = this.element();
    el.src = TRACKS[this.track].url;
    this.onTrackChange?.();
  }

  /** Seconds played of the current track. */
  get position(): number {
    return this.audioEl?.currentTime || 0;
  }

  /** Length of the current track in seconds; 0 until the browser knows it. */
  get duration(): number {
    const seconds = this.audioEl?.duration ?? 0;
    return Number.isFinite(seconds) ? seconds : 0;
  }

  seek(seconds: number): void {
    if (this.audioEl && this.duration) this.audioEl.currentTime = Math.max(0, Math.min(this.duration, seconds));
  }

  /** Loudness of the signal now, 0..1 (RMS of the waveform). */
  level(): number {
    if (!this.analyser || !this.isPlaying()) return 0;
    this.analyser.getByteTimeDomainData(this.samples);
    let sum = 0;
    for (const sample of this.samples) sum += ((sample - 128) / 128) ** 2;
    return Math.sqrt(sum / this.samples.length);
  }

  setVolume(value: number): void {
    this.volume = value;
    if (this.gain) this.gain.gain.value = value;
    else if (this.audioEl) this.audioEl.volume = value;
  }

  async start(): Promise<void> {
    if (!this.audioEl?.src) this.loadTrack(this.order[0]);
    const el = this.element();
    const ctx = this.ensureContext();
    if (!this.mediaNode) {
      this.filter = ctx.createBiquadFilter();
      this.filter.type = 'lowpass';
      // Heard through the hull: a low-pass between 18 kHz (clear) and 500 Hz (thick wall).
      this.filter.frequency.value = 18000 * Math.pow(500 / 18000, DEFAULT_MUFFLE);
      this.gain = ctx.createGain();
      this.mediaNode = ctx.createMediaElementSource(el);
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.samples = new Uint8Array(this.analyser.fftSize);
      this.mediaNode.connect(this.filter).connect(this.gain).connect(this.analyser).connect(ctx.destination);
      this.setVolume(this.volume);
    }
    // A start by hand overrides a paused scene.
    const attempt = ++this.attempt;
    this.wanted = true;
    this.held = false;
    // Both calls must start inside the user's gesture, so nothing is awaited between.
    const resumed = ctx.state === 'suspended' ? ctx.resume() : Promise.resolve();
    const playing = el.play();
    this.onStateChange?.();
    try {
      await Promise.all([resumed, playing]);
    } catch (error) {
      // Our own pause() cancels a song that is still loading: not a failure.
      if (attempt !== this.attempt || this.held) return;
      this.wanted = false;
      this.onStateChange?.();
      throw error;
    }
    if (attempt === this.attempt) this.active = true;
  }

  /** Silence while the scene is paused; the music returns with it. */
  hold(held: boolean): void {
    this.held = held;
    if (this.wanted && this.audioEl) {
      if (held) this.audioEl.pause();
      // Refused only if held or stopped again meanwhile.
      else void this.audioEl.play().then(() => { this.active = this.wanted; }, () => {});
    }
    this.onStateChange?.();
  }

  stop(): void {
    this.attempt++;
    this.wanted = false;
    this.audioEl?.pause();
    this.active = false;
    this.onStateChange?.();
  }

  isPlaying(): boolean {
    return this.active && !!this.audioEl && !this.audioEl.paused;
  }

  private ensureContext(): AudioContext {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx ??= new AudioCtx();
    return this.ctx;
  }

  dispose(): void {
    this.stop();
    void this.ctx?.close();
    this.ctx = null;
    this.mediaNode?.disconnect();
    this.mediaNode = null;
    this.analyser = null;
    this.audioEl = null;
  }
}
