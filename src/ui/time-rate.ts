/** Long enough that a fixed physics step does not look like a change of speed. */
const WINDOW_MS = 1000;
/** A gap this long is a hidden tab, not a slow machine. */
const GAP_MS = 3000;

/**
 * The speed the scene really reaches, sim seconds per wall second.
 * The label is empty while the scene keeps up.
 */
export class TimeRate {
  private sim = 0;
  private wall = Number.NaN;
  private last = 0;
  private chosen = 0;
  private label = '';
  private slow = 0;
  private picked: number | null = null;
  /** Where the speed slider has to end, once per pick; else null. */
  end: number | null = null;

  /** The user chose this speed on the slider. */
  pick(speed: number): void {
    this.picked = speed;
  }

  read(simTime: number, now: number, chosen: number, paused: boolean): string {
    const broken = paused || chosen !== this.chosen || simTime < this.sim || now - this.last > GAP_MS;
    this.last = now;
    this.end = null;
    if (broken || Number.isNaN(this.wall)) {
      this.label = '';
      this.slow = 0;
      this.restart(simTime, now, chosen);
    } else if (now - this.wall >= WINDOW_MS) {
      const rate = (simTime - this.sim) / ((now - this.wall) / 1000);
      this.label = rate < 0.9 * chosen ? `${short(rate)}× із ${short(chosen)}×` : '';
      // One slow second is a hiccup; three are the machine.
      this.slow = this.label ? this.slow + 1 : 0;
      // Once per pick: where frames are the limit, a lower choice lags as well.
      if (this.slow >= 3 && chosen === this.picked) {
        this.picked = null;
        // Below 1x the slider would have nothing left to choose.
        const end = Math.max(1, Math.floor(rate * 20) / 20);
        if (end < chosen) this.end = end;
      }
      this.restart(simTime, now, chosen);
    }
    return this.label;
  }

  private restart(simTime: number, now: number, chosen: number): void {
    this.sim = simTime;
    this.wall = now;
    this.chosen = chosen;
  }
}

const short = (rate: number): string => String(Number(rate.toFixed(rate < 1 ? 2 : 1)));
