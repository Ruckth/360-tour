/**
 * One active count sheet per round and staff member on a phone: only the sheet holding the lock keeps
 * counts on the phone and sends them. Another tab (or another sheet on the page) waits, says the count
 * is open elsewhere, and can take it over. It also gets it by itself once the holder lets go.
 *
 * Web Locks where the browser has them. Elsewhere, or where the page may not use them (a request refused for
 * any reason but a takeover), a lease in storage that the holder renews, with the page's own holders known at once.
 *
 * A sheet that closes lets go at once. The next sheet on the page (back from the review, opened again) may ask
 * a moment before the lock is free, so it says the count is open elsewhere only after a short wait.
 */
export type SheetLockEvents = { granted: () => void; elsewhere: () => void };

const LEASE_MS = 6_000;
const BEAT_MS = 2_000;
const GRACE_MS = 300;

/** Claims the sheet for `name`; `steal` takes it from whoever holds it. Returns the release. */
export function claimSheet(name: string, steal: boolean, on: SheetLockEvents): () => void {
  return typeof navigator !== "undefined" && navigator.locks ? viaWebLocks(name, steal, on) : viaLease(name, steal, on);
}

const aborted = (error: unknown) => (error as { name?: unknown } | null)?.name === "AbortError";

function viaWebLocks(name: string, steal: boolean, on: SheetLockEvents) {
  let done = false;
  let lease: (() => void) | null = null;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const waiting = new AbortController();
  let grace: number | undefined;
  const hold = async () => {
    window.clearTimeout(grace);
    if (done) return;
    on.granted();
    await held;
  };
  // Held elsewhere, or lost to a sheet that took it over: wait for it to be free again.
  const wait = (delay: number) => {
    if (done || lease) return;
    if (delay) grace = window.setTimeout(() => { if (!done) on.elsewhere(); }, delay);
    else on.elsewhere();
    void navigator.locks.request(name, { signal: waiting.signal }, hold).catch(failed);
  };
  // A takeover (AbortError) is waited out; any other refusal, once, falls back to the lease.
  const failed = (error: unknown) => {
    if (done || lease) return;
    if (aborted(error)) return wait(0);
    window.clearTimeout(grace);
    lease = viaLease(name, steal, on);
  };
  if (steal) {
    void navigator.locks.request(name, { steal: true }, hold).catch(failed);
  } else {
    void navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
      if (lock) return hold();
      wait(GRACE_MS);
    }).catch(failed);
  }
  return () => {
    done = true;
    window.clearTimeout(grace);
    waiting.abort();
    release();
    lease?.();
  };
}

// The sheet on this page holding each name, and the sheets waiting on it, so they hear at once.
const onPage = new Map<string, string>();
const pageWaiters = new Map<string, Set<() => void>>();
const tell = (name: string) => {
  for (const check of [...(pageWaiters.get(name) ?? [])]) check();
};

function viaLease(name: string, steal: boolean, on: SheetLockEvents) {
  const id = Math.random().toString(36).slice(2);
  const key = `${name}:lease`;
  let owner = false;
  const read = (): { id: string; at: number } | null => {
    try {
      return JSON.parse(window.localStorage.getItem(key) ?? "null") as { id: string; at: number } | null;
    } catch {
      return null;
    }
  };
  const renew = () => {
    try {
      window.localStorage.setItem(key, JSON.stringify({ id, at: Date.now() }));
    } catch {
      // Storage is unavailable: the page's own holders still keep one sheet at a time.
    }
  };
  const free = () => {
    const holder = onPage.get(name);
    const lease = read();
    // A lease stamped far in the future (a clock set back since) runs out as one far in the past does.
    return (!holder || holder === id) && (!lease || lease.id === id || Math.abs(Date.now() - lease.at) > LEASE_MS);
  };
  const take = () => {
    owner = true;
    onPage.set(name, id);
    renew();
    on.granted();
    tell(name);
  };
  const lose = () => {
    owner = false;
    if (onPage.get(name) === id) onPage.delete(name);
    on.elsewhere();
  };
  const taken = () => onPage.get(name) !== id || (read()?.id ?? id) !== id;
  if (steal || free()) take();
  else on.elsewhere();
  const check = () => {
    if (!owner) {
      if (free()) take();
    } else if (taken()) lose();
  };
  const waiters = pageWaiters.get(name) ?? new Set();
  waiters.add(check);
  pageWaiters.set(name, waiters);
  const timer = window.setInterval(() => {
    check();
    if (owner) renew();
  }, BEAT_MS);
  const onStorage = (event: StorageEvent) => {
    if (event.key === key) check();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("storage", onStorage);
    waiters.delete(check);
    if (!owner) return;
    owner = false;
    onPage.delete(name);
    try {
      if (read()?.id === id) window.localStorage.removeItem(key);
    } catch {
      // Storage is unavailable.
    }
    tell(name);
  };
}
