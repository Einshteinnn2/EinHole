import { DEFAULT_MUFFLE, DEFAULT_VOLUME, TRACKS } from './tracks.ts';

/**
 * Strictly isolated AudioSignalSource contract (default modulation = 0, pure physics mode).
 */
export interface AudioSignalFrame {
  bass: number;      // 0..1
  mid: number;       // 0..1
  high: number;      // 0..1
  energy: number;    // 0..1
  beatPulse: number; // 0..1 (exponentially decaying beat trigger)
  active: boolean;
}

export interface AudioSignalSource {
  readonly id: string;
  start(): Promise<void>;
  stop(): void;
  sample(dt: number): AudioSignalFrame;
  dispose(): void;
}

export interface AudioModulationConfig {
  /** Master reactivity strength (0 = pure physics, 0..1) */
  reactivity: number;
  coronaWeight: number;
  turbulenceWeight: number;
  bloomWeight: number;
  fieldPulseWeight: number;
}

export const DEFAULT_AUDIO_CONFIG: AudioModulationConfig = {
  reactivity: 0.0,
  coronaWeight: 0.65,
  turbulenceWeight: 0.55,
  bloomWeight: 0.45,
  fieldPulseWeight: 0.0,
};

export const SILENT_FRAME: AudioSignalFrame = {
  bass: 0,
  mid: 0,
  high: 0,
  energy: 0,
  beatPulse: 0,
  active: false,
};

abstract class BaseAnalyserAudioSource implements AudioSignalSource {
  abstract readonly id: string;
  protected ctx: AudioContext | null = null;
  protected analyser: AnalyserNode | null = null;
  protected freqData: Uint8Array<ArrayBuffer> | null = null;
  protected active = false;

  private prevEnergy = 0;
  private avgEnergy = 0.05;
  private beatPulse = 0;
  private readonly frame: AudioSignalFrame = {
    bass: 0,
    mid: 0,
    high: 0,
    energy: 0,
    beatPulse: 0,
    active: false,
  };

  protected ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.78;
      this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
    }
    return this.ctx;
  }

  abstract start(): Promise<void>;
  abstract stop(): void;

  sample(dt: number): AudioSignalFrame {
    const safeDt = Math.max(0.001, Math.min(dt, 0.1));
    if (!this.active || !this.analyser || !this.freqData) {
      this.beatPulse *= Math.exp(-6.5 * safeDt);
      this.frame.bass = 0;
      this.frame.mid = 0;
      this.frame.high = 0;
      this.frame.energy = 0;
      this.frame.beatPulse = this.beatPulse;
      this.frame.active = false;
      return this.frame;
    }

    this.analyser.getByteFrequencyData(this.freqData);
    const bins = this.freqData.length;
    const bassEnd = Math.max(1, Math.floor(bins * 0.08));
    const midEnd = Math.max(bassEnd + 1, Math.floor(bins * 0.35));

    let bassSum = 0;
    for (let i = 0; i < bassEnd; i++) bassSum += this.freqData[i];
    let midSum = 0;
    for (let i = bassEnd; i < midEnd; i++) midSum += this.freqData[i];
    let highSum = 0;
    for (let i = midEnd; i < bins; i++) highSum += this.freqData[i];

    const bass = Math.min(1, bassSum / (bassEnd * 255));
    const mid = Math.min(1, midSum / ((midEnd - bassEnd) * 255));
    const high = Math.min(1, highSum / ((bins - midEnd) * 255));
    const energy = Math.min(1, bass * 0.5 + mid * 0.35 + high * 0.15);

    // Onset / beat detector with exponential decay
    this.avgEnergy = this.avgEnergy * 0.94 + energy * 0.06;
    const flux = energy - this.prevEnergy;
    this.prevEnergy = energy;
    if (energy > this.avgEnergy * 1.28 && flux > 0.035) {
      this.beatPulse = 1.0;
    } else {
      this.beatPulse *= Math.exp(-7.5 * safeDt);
    }

    this.frame.bass = bass;
    this.frame.mid = mid;
    this.frame.high = high;
    this.frame.energy = energy;
    this.frame.beatPulse = this.beatPulse;
    this.frame.active = true;
    return this.frame;
  }

  dispose(): void {
    this.stop();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.analyser = null;
    this.freqData = null;
  }
}

/**
 * Local audio file playback source (play / pause / seek).
 */
export class FileAudioSource extends BaseAnalyserAudioSource {
  readonly id = 'file';
  private audioEl: HTMLAudioElement | null = null;
  private mediaNode: MediaElementAudioSourceNode | null = null;
  private objectUrl: string | null = null;
  fileName = '';
  /** Position in the built-in playlist; -1 while a local file is loaded. */
  track = -1;
  onTrackChange: (() => void) | null = null;
  private filter: BiquadFilterNode | null = null;
  private gain: GainNode | null = null;
  private volume = DEFAULT_VOLUME;
  private muffle = DEFAULT_MUFFLE;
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
      this.audioEl.addEventListener('ended', () => {
        if (this.track < 0) return;
        this.loadTrack(this.track + 1);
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
    this.track = (index + TRACKS.length) % TRACKS.length;
    this.fileName = TRACKS[this.track].title;
    const el = this.element();
    el.loop = false;
    el.src = TRACKS[this.track].url;
    this.onTrackChange?.();
  }

  setVolume(value: number): void {
    this.volume = value;
    if (this.gain) this.gain.gain.value = value;
    else if (this.audioEl) this.audioEl.volume = value;
  }

  /** 0 is clear, 1 is heard through a thick wall (low-pass from 18 kHz to 500 Hz). */
  setMuffle(value: number): void {
    this.muffle = value;
    if (this.filter) this.filter.frequency.value = 18000 * Math.pow(500 / 18000, value);
  }

  loadFile(file: File): void {
    this.stop();
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.fileName = file.name;
    this.objectUrl = URL.createObjectURL(file);
    this.track = -1;
    const el = this.element();
    el.loop = true;
    el.src = this.objectUrl;
    this.onTrackChange?.();
  }

  async start(): Promise<void> {
    if (!this.audioEl?.src) this.loadTrack(0);
    const el = this.element();
    const ctx = this.ensureContext();
    if (!this.mediaNode && this.analyser) {
      this.filter = ctx.createBiquadFilter();
      this.filter.type = 'lowpass';
      this.gain = ctx.createGain();
      this.mediaNode = ctx.createMediaElementSource(el);
      // The analyser hears the full song; only the speakers get the soft version.
      this.mediaNode.connect(this.analyser);
      this.analyser.connect(this.filter).connect(this.gain).connect(ctx.destination);
      this.setVolume(this.volume);
      this.setMuffle(this.muffle);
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

  seek(normalized: number): void {
    if (!this.audioEl || !Number.isFinite(this.audioEl.duration) || this.audioEl.duration <= 0) {
      return;
    }
    this.audioEl.currentTime = Math.max(0, Math.min(1, normalized)) * this.audioEl.duration;
  }

  getProgress(): number {
    if (!this.audioEl || !Number.isFinite(this.audioEl.duration) || this.audioEl.duration <= 0) {
      return 0;
    }
    return this.audioEl.currentTime / this.audioEl.duration;
  }

  isPlaying(): boolean {
    return this.active && !!this.audioEl && !this.audioEl.paused;
  }

  override dispose(): void {
    super.dispose();
    if (this.mediaNode) {
      this.mediaNode.disconnect();
      this.mediaNode = null;
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.audioEl = null;
  }
}

/**
 * Live microphone audio source with graceful permission-denial handling.
 */
export class MicrophoneAudioSource extends BaseAnalyserAudioSource {
  readonly id = 'microphone';
  private stream: MediaStream | null = null;
  private streamNode: MediaStreamAudioSourceNode | null = null;
  lastError: string | null = null;

  async start(): Promise<void> {
    this.lastError = null;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.lastError = 'Микрофон недоступен в этом браузере.';
      this.active = false;
      return;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      if (this.analyser) {
        this.streamNode = ctx.createMediaStreamSource(this.stream);
        // Do NOT connect to destination to prevent feedback loop
        this.streamNode.connect(this.analyser);
      }
      this.active = true;
    } catch (err) {
      this.lastError =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Доступ к микрофону отклонён пользователем.'
          : 'Не удалось подключить микрофон.';
      this.active = false;
    }
  }

  stop(): void {
    this.active = false;
    if (this.streamNode) {
      this.streamNode.disconnect();
      this.streamNode = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
  }
}
