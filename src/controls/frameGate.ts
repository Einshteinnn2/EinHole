/**
 * Frames a user action keeps a paused scene drawing: one second. That covers a
 * file read after the click, and the gas layer, which measures the frame rate
 * between gaps shorter than half a second, never reads an idle pause as slow.
 */
export const AFTER_INPUT = 60;

/**
 * Says whether a paused scene has to be drawn again. The canvas keeps the last
 * drawn picture, so a still scene costs the graphics card nothing.
 */
export class FrameGate {
  private readonly last: number[] = [];
  private pending = AFTER_INPUT;

  /** A user action may change anything that is drawn. */
  invalidate(): void {
    this.pending = AFTER_INPUT;
  }

  /** `state`: numbers that move the picture without a user action. */
  shouldDraw(paused: boolean, state: readonly number[]): boolean {
    let changed = state.length !== this.last.length;
    for (let i = 0; i < state.length; i++) {
      // Under a tenth of a pixel. Compared with the last drawn state, so it cannot creep.
      if (!(Math.abs(state[i] - this.last[i]) <= 1e-4)) changed = true;
    }
    if (changed) {
      this.last.length = 0;
      this.last.push(...state);
    }
    if (!paused || changed) return true;
    if (this.pending <= 0) return false;
    this.pending--;
    return true;
  }
}
