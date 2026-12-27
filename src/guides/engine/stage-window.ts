/**
 * The frame's own window, set up before any app code runs: its own storage (a guide never touches the counts or
 * settings kept on this device), its own clock (guides always show the same day) and no keyboard focus while it plays.
 */
/** Friday 25 December 2026, 10:00 at the resort. */
const START = Date.UTC(2026, 11, 25, 3, 0);
const RealDate = Date;
let base = RealDate.now();
/** Back to the start of the sample day, for a new copy of the screen. */
export const setClock = () => { base = RealDate.now(); };
let ahead = 0;
/**
 * Moves the frame's clocks on by `ms`. The app ignores presses in the first moments of a new sheet; a step done out of
 * sight has nobody to protect, so that time passes at once.
 */
export const skipAhead = (ms: number) => { ahead += ms; base -= ms; };
const now = () => START + (RealDate.now() - base);

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}
export const stores = { local: memoryStorage(), session: memoryStorage() };
/** `focus`: the app may not move the keyboard focus. `fast`: its short waits are cut, while earlier steps are done out of sight. */
export const hold = { focus: true, fast: false };

export function setUpStageWindow() {
  Object.defineProperty(window, "localStorage", { configurable: true, value: stores.local });
  Object.defineProperty(window, "sessionStorage", { configurable: true, value: stores.session });
  // One reader, one frame: locks between tabs have nothing to guard here.
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    request: async (_name: string, options: unknown, run?: (lock: object) => unknown) => await (run ?? (options as (lock: object) => unknown))({}),
  } });
  // The real Date with another "now", not a subclass: @date-fns/tz copies its methods from Date.prototype, and with a
  // subclass it finds none and shows the reader's own zone instead of the resort's.
  window.Date = new Proxy(RealDate, {
    construct: (date, args, made) => Reflect.construct(date, args.length ? args : [now()], made) as object,
    get: (date, key) => key === "now" ? now : Reflect.get(date, key) as unknown,
  });
  const sinceStart = performance.now.bind(performance), stamp = Object.getOwnPropertyDescriptor(Event.prototype, "timeStamp")!.get!;
  performance.now = () => sinceStart() + ahead;
  const nextFrame = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (draw) => nextFrame((at) => draw(at + ahead));
  Object.defineProperty(Event.prototype, "timeStamp", { configurable: true, get(this: Event) { return (stamp.call(this) as number) + ahead; } });
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (options) { if (!hold.focus) focus.call(this, options); };
  // While earlier steps are replayed out of sight, the app's short waits (autosave, a sheet closing) are cut so they
  // do not hold the reader up.
  const later = window.setTimeout.bind(window) as (run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => number;
  // A message that stays a few seconds is not a wait: it may be the proof of a step.
  window.setTimeout = ((run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => later(run, hold.fast && ms < 2000 ? Math.min(ms, 12) : ms, ...args)) as unknown as typeof window.setTimeout;
  // Pages scroll at once here: the driver moves them on its own clock.
  document.documentElement.style.scrollBehavior = "auto";
}
