import type { MusicPlayer } from '../audio/music.ts';
import { DEFAULT_VOLUME } from '../audio/tracks.ts';
import { ICONS } from './hudMarkup.ts';

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
/** A touch has no hover: the volume leaves by itself after this time. */
const TOUCH_VOLUME_MS = 4000;

/** What the sound controls need from the rest of the HUD. */
export interface SoundPanelHost {
  onSoundChosen: () => void;
  showTracks: () => void;
  paintRanges: () => void;
}

/** The music button, the volume, the track list, the seek bar and the light behind them. */
export class SoundPanel {
  private readonly element: HTMLElement;
  private readonly light: HTMLElement;
  /** Unrounded, so that small trackpad steps add up. */
  private volume = DEFAULT_VOLUME;
  private soundTimer = 0;
  private readonly events = new AbortController();
  private glowFrame = 0;
  private glowLevel = 0;
  private seeking = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly music: MusicPlayer,
    private readonly host: SoundPanelHost,
  ) {
    this.element = this.q('.sound');
    this.light = this.q('#sound-glow');
    this.bind();
    this.sync();
  }

  /** Background music: the shuffled playlist, without touching the picture. */
  async start(): Promise<boolean> {
    if (!this.music.on) await this.play();
    return this.music.isPlaying();
  }

  /** Escape closes the open volume; false when it was not open. */
  escape(): boolean {
    if (!this.element.classList.contains('open')) return false;
    if (this.element.contains(document.activeElement)) this.q('#btn-music').focus();
    this.setOpen(false);
    return true;
  }

  dispose(): void {
    window.clearTimeout(this.soundTimer);
    cancelAnimationFrame(this.glowFrame);
    this.events.abort();
  }

  private q(sel: string): HTMLElement {
    const el = this.root.querySelector(sel);
    if (!el) throw new Error(`Missing HUD element: ${sel}`);
    return el as HTMLElement;
  }

  private async play(): Promise<void> {
    const status = this.q('#audio-status');
    status.hidden = true;
    try {
      await this.music.start();
    } catch {
      status.textContent = 'Не вдалося ввімкнути звук';
      status.hidden = false;
      // The message lives in the track panel: open it, or nobody sees it.
      this.host.showTracks();
    }
    this.sync();
  }

  private bind(): void {
    const { signal } = this.events;
    const toggle = this.q('#btn-music');
    const slider = this.q('#ctl-volume') as HTMLInputElement;

    toggle.addEventListener('click', (e) => {
      this.host.onSoundChosen();
      if (this.music.on) this.music.stop();
      else void this.play();
      this.setOpen(true);
      // Enter or Space keep the focus, so the volume stays; a finger lets it go by itself.
      if ((e as PointerEvent).pointerType === 'touch') this.closeSoundSoon(TOUCH_VOLUME_MS);
    });
    this.music.onStateChange = () => this.sync();
    slider.addEventListener('input', () => this.setVolume(Number(slider.value)));
    // A mouse drag must not keep the focus, or the volume would stay open after it.
    slider.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'touch') this.closeSoundSoon(TOUCH_VOLUME_MS);
      if (e.pointerType !== 'mouse') return;
      slider.blur();
      if (!this.element.matches(':hover')) this.setOpen(false);
    });
    slider.addEventListener('pointerdown', () => window.clearTimeout(this.soundTimer));

    // Wheel and trackpad change the volume and never reach the page or the scene.
    this.element.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? -e.deltaX : e.deltaY;
      this.setVolume(this.volume - delta * (e.deltaMode === 1 ? 16 : 1) / 1000);
      this.setOpen(true);
    }, { passive: false, signal });

    // A mouse opens the volume by pointing, the keyboard by focus, a finger by the tap.
    this.element.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') this.setOpen(true);
    }, { signal });
    this.element.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') this.closeSoundSoon(500);
    }, { signal });
    this.element.addEventListener('focusin', (e) => {
      if ((e.target as Element).matches(':focus-visible')) this.setOpen(true);
    }, { signal });
    this.element.addEventListener('focusout', (e) => {
      // No new target means a blur after a drag or a click, not a keyboard leaving.
      if (e.relatedTarget && !this.element.contains(e.relatedTarget as Node)) this.closeSoundSoon(500);
    }, { signal });
    window.addEventListener('pointerdown', (e) => {
      if (!this.element.contains(e.target as Node)) this.setOpen(false);
    }, { capture: true, signal });

    this.bindTracks();
  }

  private bindTracks(): void {
    const seek = this.q('#ctl-seek') as HTMLInputElement;
    const rows = this.root.querySelectorAll<HTMLButtonElement>('[data-track]');
    const mark = () => rows.forEach((row) => {
      const current = Number(row.dataset.track) === this.music.track;
      row.classList.toggle('active', current);
      row.setAttribute('aria-pressed', String(current));
    });
    rows.forEach((row) => row.addEventListener('click', () => {
      this.host.onSoundChosen();
      if (Number(row.dataset.track) !== this.music.track) this.music.loadTrack(Number(row.dataset.track));
      void this.play();
    }));
    this.music.onTrackChange = mark;
    this.music.onTimeChange = () => this.syncSeek();
    mark();

    // While a finger or a mouse holds the bar, playback must not pull the thumb away.
    seek.addEventListener('pointerdown', () => { this.seeking = true; });
    const release = () => { this.seeking = false; this.syncSeek(); };
    seek.addEventListener('pointerup', release);
    seek.addEventListener('pointercancel', release);
    seek.addEventListener('input', () => {
      this.music.seek(Number(seek.value));
      this.q('#seek-now').textContent = clock(Number(seek.value));
    });
  }

  private syncSeek(): void {
    const seek = this.q('#ctl-seek') as HTMLInputElement;
    const total = this.music.duration;
    seek.disabled = !total;
    seek.max = String(total || 1);
    if (!this.seeking) seek.value = String(this.music.position);
    this.q('#seek-now').textContent = clock(Number(seek.value) && total ? Number(seek.value) : 0);
    this.q('#seek-total').textContent = clock(total);
    this.host.paintRanges();
  }

  setOpen(open: boolean): void {
    window.clearTimeout(this.soundTimer);
    this.element.classList.toggle('open', open);
  }

  private closeSoundSoon(delay: number): void {
    window.clearTimeout(this.soundTimer);
    // Not while the keyboard is on the control.
    this.soundTimer = window.setTimeout(() => {
      if (!this.element.querySelector(':focus-visible')) this.setOpen(false);
    }, delay);
  }

  /** A light behind the audio block: it says where the music comes from and follows its loudness. */
  private glow(playing: boolean): void {
    this.light.classList.toggle('on', playing);
    if (!playing || this.glowFrame || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let last = 0;
    const step = (now: number) => {
      // Runs on while the light fades out, then stops.
      if (!this.music.isPlaying() && this.glowLevel < 0.01) { this.glowFrame = 0; return; }
      this.glowFrame = requestAnimationFrame(step);
      if (now - last < 33) return;
      last = now;
      const target = Math.min(1, this.music.level() * 4.5);
      // A quick rise and a slow fall: a pulse, not a flicker.
      this.glowLevel += (target - this.glowLevel) * (target > this.glowLevel ? 0.3 : 0.08);
      this.light.style.setProperty('--level', this.glowLevel.toFixed(3));
    };
    this.glowFrame = requestAnimationFrame(step);
  }

  setVolume(value: number): void {
    this.volume = Math.max(0, Math.min(1, value));
    this.music.setVolume(this.volume);
    (this.q('#ctl-volume') as HTMLInputElement).value = String(this.volume);
    this.q('#val-volume').textContent = `${Math.round(this.volume * 100)}%`;
    this.host.paintRanges();
  }

  private sync(): void {
    const playing = this.music.on;
    this.glow(this.music.on);
    const button = this.q('#btn-music');
    const label = playing ? 'Вимкнути музику' : 'Увімкнути музику';
    if (button.getAttribute('aria-label') === label) return;
    button.innerHTML = playing ? ICONS.soundOn : ICONS.soundOff;
    button.setAttribute('aria-label', label);
    button.title = label;
    button.setAttribute('aria-pressed', String(playing));
  }
}
