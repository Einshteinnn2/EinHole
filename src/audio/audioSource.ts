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

  loadFile(file: File): void {
    this.stop();
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.fileName = file.name;
    this.objectUrl = URL.createObjectURL(file);

    if (!this.audioEl) {
      this.audioEl = new Audio();
      this.audioEl.crossOrigin = 'anonymous';
      this.audioEl.loop = true;
    }
    this.audioEl.src = this.objectUrl;
  }

  async start(): Promise<void> {
    if (!this.audioEl || !this.objectUrl) {
      throw new Error('Аудиофайл не выбран.');
    }
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (!this.mediaNode && this.analyser) {
      this.mediaNode = ctx.createMediaElementSource(this.audioEl);
      this.mediaNode.connect(this.analyser);
      this.analyser.connect(ctx.destination);
    }
    await this.audioEl.play();
    this.active = true;
  }

  stop(): void {
    if (this.audioEl) {
      this.audioEl.pause();
    }
    this.active = false;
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
