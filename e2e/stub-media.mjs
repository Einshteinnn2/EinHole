// Music without the network or a codec: keep only who is playing.
export function stubMedia() {
  const playing = new Set();
  const media = HTMLMediaElement.prototype;
  media.play = function () { playing.add(this); return Promise.resolve(); };
  media.pause = function () { playing.delete(this); };
  Object.defineProperty(media, 'paused', { configurable: true, get() { return !playing.has(this); } });
  Object.defineProperty(media, 'src', { configurable: true,
    get() { return this.dataset.src ?? ''; },
    set(url) { this.dataset.src = url; this.dataset.time = 0; this.dispatchEvent(new Event('durationchange')); } });
  // A 200 s track: enough to seek in.
  Object.defineProperty(media, 'duration', { configurable: true, get() { return this.dataset.src ? 200 : NaN; } });
  Object.defineProperty(media, 'currentTime', { configurable: true,
    get() { return Number(this.dataset.time ?? 0); },
    set(time) { this.dataset.time = time; this.dispatchEvent(new Event('timeupdate')); } });
  window.musicTime = () => [...playing][0]?.currentTime ?? -1;
  window.musicPlaying = () => playing.size > 0;
  window.musicSource = () => [...playing][0]?.src ?? '';
}
