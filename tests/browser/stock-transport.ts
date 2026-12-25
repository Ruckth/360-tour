import type { createFixtureBackend, StockFixtureOptions } from "../support/stock-backend";
import type { StockPerson } from "../support/stock-people";
import { post } from "./checkout-transport";
import { notifyFixtureStore, registerFixtureBackend } from "./convex-mock";

type StockBackend = Awaited<ReturnType<typeof createFixtureBackend>>;
type Entry = { name: string; args: Record<string, unknown>; person: string; seen: number; value: unknown; error?: unknown };
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * The Stock database behind the page (tests/support/stock-backend.ts): every query and mutation is answered by the
 * app's own Convex function, as the person signed in. After a write, and again once the jobs it scheduled have run,
 * every query still on screen is read again, as the live client would.
 */
export async function openStockDatabase(options: StockFixtureOptions, start: StockPerson) {
  return openFixtureDatabase<StockPerson>("stock", options, start);
}

/** The same for any fixture database whose backend has these methods (the customer visit fixture). */
export async function openFixtureDatabase<Person extends string>(harness: "stock" | "visit", options: object, start: Person) {
  const session = await post<string>({ kind: "create", harness, options });
  const call = <K extends keyof StockBackend>(method: K, ...args: unknown[]) =>
    post<Awaited<ReturnType<StockBackend[K]>>>({ kind: "call", session, method, args });
  let person: string = start;
  // One pass over the page's queries. An entry the page didn't read in the latest pass is off screen.
  let pass = 0;
  const cache = new Map<string, Entry>();
  /** Every query the server refused or failed on, by name: a page must not ask for what the person may not see. */
  const refused: string[] = [];

  async function load(entry: Entry) {
    try {
      entry.value = await call("readFixtureQuery", entry.person, entry.name, entry.args);
      entry.error = undefined;
    } catch (error) {
      // The page is leaving (its request was dropped): keep the last answer.
      if (error instanceof TypeError) return;
      entry.error = error;
      refused.push(entry.name);
    }
  }
  /** Keeps the queries on screen and reads them again; forgets the rest. */
  async function refresh() {
    pass += 1;
    notifyFixtureStore();
    await nextTask();
    for (const [key, entry] of cache) if (entry.seen < pass) cache.delete(key);
    await Promise.all([...cache.values()].map(load));
    notifyFixtureStore();
  }
  async function write(name: string, args: Record<string, unknown>) {
    let scheduled = false;
    try {
      const result = await call("runFixtureMutation", person, name, args);
      scheduled = result.scheduled;
      return result.value;
    } finally {
      await refresh();
      if (scheduled) void call("settle").then(refresh);
    }
  }

  registerFixtureBackend({
    handles: () => true,
    read(name, args) {
      const key = JSON.stringify([person, name, args]);
      let entry = cache.get(key);
      if (!entry) {
        entry = { name, args, person, seen: pass, value: undefined };
        cache.set(key, entry);
        void load(entry).then(notifyFixtureStore);
      }
      entry.seen = pass;
      if (entry.error) throw entry.error;
      return entry.value;
    },
    write,
  });
  return {
    ...await call("branches"),
    /** Any other method of the fixture backend, for data a page can't make through the app yet. */
    extra: <T>(method: string, ...args: unknown[]) => call(method as keyof StockBackend, ...args) as Promise<T>,
    /** Any other backend method, as the person signed in (the customer visit fixture's file requests). */
    callAsPerson: <T>(method: string, ...args: unknown[]) => call(method as keyof StockBackend, person, ...args) as Promise<T>,
    refused,
    /** Reads what is on screen again and forgets the rest, a page that failed included. */
    refresh,
    /** A write as the person signed in, for something a colleague does while a page is open. */
    write,
    /** From now on the page reads and writes as this person, on the same database. */
    signIn(next: Person) {
      person = next;
      cache.clear();
    },
  };
}
