import type { createFixtureBackend, StockFixtureOptions } from "../support/stock-backend";
import type { StockPerson } from "../support/stock-people";
import { post } from "./checkout-transport";
import { notifyFixtureStore, registerFixtureBackend } from "./convex-mock";

type StockBackend = Awaited<ReturnType<typeof createFixtureBackend>>;
type Entry = { name: string; args: Record<string, unknown>; person: StockPerson; seen: number; value: unknown; error?: unknown };
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * The Stock database behind the page (tests/support/stock-backend.ts): every query and mutation is answered by the
 * app's own Convex function, as the person signed in. After a write, and again once the jobs it scheduled have run,
 * every query still on screen is read again, as the live client would.
 */
export async function openStockDatabase(options: StockFixtureOptions, start: StockPerson) {
  const session = await post<string>({ kind: "create", harness: "stock", options });
  const call = <K extends keyof StockBackend>(method: K, ...args: Parameters<StockBackend[K]>) =>
    post<Awaited<ReturnType<StockBackend[K]>>>({ kind: "call", session, method, args });
  let person = start;
  // One pass over the page's queries. An entry the page didn't read in the latest pass is off screen.
  let pass = 0;
  const cache = new Map<string, Entry>();

  async function load(entry: Entry) {
    try {
      entry.value = await call("readFixtureQuery", entry.person, entry.name, entry.args);
      entry.error = undefined;
    } catch (error) {
      // The page is leaving (its request was dropped): keep the last answer.
      if (error instanceof TypeError) return;
      entry.error = error;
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
    /** Reads what is on screen again and forgets the rest, a page that failed included. */
    refresh,
    /** From now on the page reads and writes as this person, on the same database. */
    signIn(next: StockPerson) {
      person = next;
      cache.clear();
    },
  };
}
