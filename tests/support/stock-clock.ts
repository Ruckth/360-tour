import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The Stock fixtures' "now": Saturday 7 November 2026, 10:00 in Bangkok, on the page and in the database.
 * `tests/browser/stock.html` moves the page's clock to the same moment.
 */
export const STOCK_NOW = Date.parse("2026-11-07T10:00:00+07:00");

/** One fixture database's clock. Seeding moves it from day to day; afterwards it stays on STOCK_NOW. */
export type StockClock = { now: number };
const clocks = new AsyncLocalStorage<StockClock>();

/** Runs `work` (and everything it schedules) on this database's clock. */
export function onClock<T>(clock: StockClock, work: () => T): T {
  installClock();
  return clocks.run(clock, work);
}

/** Scheduled jobs further ahead than this wait for a date the fixture's clock never runs up to. */
const SOON_MS = 1000;
type ScheduledJob = { _creationTime: number; scheduledTime: number; state: { kind: string } };
/** Whether a scheduled job still has work to do now, as opposed to waiting for a later date (a lot's expiry). */
export const jobIsOpen = (job: ScheduledJob) =>
  job.state.kind === "inProgress" || (job.state.kind === "pending" && job.scheduledTime - job._creationTime <= SOON_MS);

let installed = false;
/**
 * The Convex functions read the time from `Date`, so `Date` answers with the running database's clock, and with
 * the real time everywhere else (the Checkout and Returns fixtures share this process). A job due later than the
 * fixture's "now" (a lot's expiry in March) never comes due, because that clock doesn't move.
 */
function installClock() {
  if (installed) return;
  installed = true;
  const RealDate = globalThis.Date;
  const now = () => clocks.getStore()?.now ?? RealDate.now();
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args: unknown[], newTarget) => Reflect.construct(target, args.length ? args : [now()], newTarget) as object,
    apply: () => new RealDate(now()).toString(),
    get: (target, key) => (key === "now" ? now : Reflect.get(target, key)),
  });
  globalThis.setTimeout = new Proxy(globalThis.setTimeout, {
    apply(target, self, [handler, delay = 0, ...rest]: [() => void, number?, ...unknown[]]) {
      const later = clocks.getStore() !== undefined && delay > SOON_MS;
      return Reflect.apply(target, self, later ? [() => undefined, 0] : [handler, delay, ...rest]) as unknown;
    },
  });
}
