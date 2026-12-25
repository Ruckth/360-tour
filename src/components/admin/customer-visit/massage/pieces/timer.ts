/** Time left of a treatment from when it really started. Pure: the same after a reload and on another device. */
const WARN_BEFORE = 5 * 60_000;

export function timeLeft(startedAt: number, minutes: number, now: number) {
  const left = startedAt + minutes * 60_000 - now;
  const seconds = left >= 0 ? Math.ceil(left / 1000) : Math.floor(-left / 1000);
  return {
    left,
    over: left < 0,
    text: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
    /** The last five minutes, before it runs over. */
    ending: left >= 0 && left <= WARN_BEFORE,
  };
}
