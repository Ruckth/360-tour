/**
 * `?net=300`: an answer to a page's read takes at least this many milliseconds, as over a slow line, and every read is
 * kept in `window.fixtureReads`. `wave` is how many answers in a row it waited for: 1 = asked at once, 2 = asked only
 * after an answer of wave 1 had come. A write is kept too, as "write " and its name. `startReads()` begins a new count, at a tap for example.
 */
type FixtureRead = { name: string; args: Record<string, unknown>; asked: number; answered?: number; wave: number };
declare global { interface Window { fixtureReads: FixtureRead[]; startReads: () => void } }
export const net = Number(new URLSearchParams(location.search).get("net")) || 0;
let waves = 0, counting = 0;
window.fixtureReads = [];
window.startReads = () => { window.fixtureReads = []; waves = 0; counting += 1; };
export function watchRead(name: string, args: Record<string, unknown>) {
  const read: FixtureRead = { name, args, asked: performance.now(), wave: waves + 1 };
  const count = counting;
  window.fixtureReads.push(read);
  return async () => {
    if (net) await new Promise((resolve) => setTimeout(resolve, Math.max(0, read.asked + net - performance.now())));
    read.answered = performance.now();
    if (count === counting) waves = Math.max(waves, read.wave);
  };
}
