/** A newer request took over: whoever was waiting on the old one stops without a word. */
export class Cancelled extends Error {}

/** One clock for everything the player moves. Pause stops all of it, and a jump cancels all of it. */
export class PlayerClock {
  private turn = 0;
  private paused = false;
  instant = false;
  /** How fast it plays: 1 for the steps, more for the way there, which is presses only. */
  pace = 1;
  /** Starts a new run; anything still waiting on an earlier one stops. A pause stays: a jump plays the earlier steps in one run and the asked one in the next. */
  begin(instant = false) {
    this.turn++;
    this.instant = instant;
    return this.turn;
  }
  pause() { this.paused = true; }
  resume() { this.paused = false; }
  get isPaused() { return this.paused; }
  isCurrent(turn: number) { return turn === this.turn; }
  check(turn: number) { if (turn !== this.turn) throw new Cancelled(); }

  /** Runs `draw(0…1)` for `ms` of unpaused time. */
  async tween(turn: number, ms: number, draw: (part: number) => void) {
    this.check(turn);
    if (this.instant || ms <= 0) { draw(1); return; }
    let spent = 0, last = performance.now();
    for (;;) {
      const now = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
      this.check(turn);
      if (!this.paused) spent += Math.min(now - last, 50) * this.pace;
      last = now;
      draw(Math.min(1, spent / ms));
      if (spent >= ms) return;
    }
  }
  wait(turn: number, ms: number) { return this.tween(turn, ms, () => undefined); }
}

export const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
export const easeOut = (t: number) => 1 - (1 - t) ** 3;
