import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { getFunctionName, makeFunctionReference, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { CheckoutBackendProvider, type CheckoutBackend } from "@/components/checkout/backend";
import { track } from "./checkout-act";

/*
 * A Convex client for component tests: the real convex/react hooks (useQuery, usePaginatedQuery,
 * useMutation…) run under <ConvexProvider client={…}> against the registered functions on an
 * in-process database (convex-test), or whatever `run` answers. Reads are cached by function and
 * arguments and all re-read after every write, like a live subscription. `override` answers one
 * function differently (a lookup that fails, a page still loading) and can fall back to the real one.
 */

type Args = Record<string, unknown>;
/** Runs one function by name, as the signed-in staff member (track() real writes so act() awaits them). */
export type Runner = {
  query: (name: string, args: Args) => Promise<unknown>;
  mutation: (name: string, args: Args) => Promise<unknown>;
};
type Entry = { name: string; args: Args; value: unknown; error?: unknown; loading?: Promise<void> };
/** An override: the answer for these arguments; `next` is what the database answers (undefined while loading). */
export type Override<F extends FunctionReference<"query" | "mutation">> = (
  args: FunctionArgs<F>,
  next: (args: FunctionArgs<F>) => F extends FunctionReference<"query"> ? FunctionReturnType<F> | undefined : Promise<FunctionReturnType<F>>,
) => F extends FunctionReference<"query"> ? FunctionReturnType<F> | undefined : Promise<FunctionReturnType<F>>;

export type TestConvex = ReturnType<typeof createTestConvex>;

export function createTestConvex(run: Runner) {
  const cache = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const overrides = new Map<string, (args: Args, next: (args: Args) => unknown) => unknown>();
  let connected = true;
  const connectionListeners = new Set<() => void>();
  // Subscribers re-render before a write's promise settles, as each read had already changed.
  const notify = () => flushSync(() => listeners.forEach((fn) => fn()));

  function load(entry: Entry) {
    const loading = (async () => {
      try {
        entry.value = await run.query(entry.name, entry.args);
        entry.error = undefined;
      } catch (error) {
        entry.error = error;
      }
    })();
    entry.loading = loading;
    return loading;
  }
  /** Every read so far, read again, then every subscriber told. */
  async function refresh() {
    await Promise.all([...cache.values()].map(load));
    notify();
  }
  function cached(name: string, args: Args) {
    const key = JSON.stringify([name, args]);
    let entry = cache.get(key);
    if (!entry) {
      entry = { name, args, value: undefined };
      cache.set(key, entry);
      void track(load(entry).then(notify));
    }
    if (entry.error) throw entry.error;
    return entry.value;
  }
  function read(name: string, args: Args) {
    const override = overrides.get(name);
    return override ? override(args, (next) => cached(name, next)) : cached(name, args);
  }
  function mutate(name: string, args: Args) {
    const override = overrides.get(name);
    // Not tracked here: a test's never-answering write must not hold act() open. The runner tracks real writes.
    return Promise.resolve(override ? override(args, (next) => run.mutation(name, next)) : run.mutation(name, args));
  }

  const client = {
    logger: { log: () => {}, logVerbose: () => {}, warn: () => {}, error: () => {} },
    watchQuery: (query: FunctionReference<"query">, args: Args = {}) => ({
      onUpdate: (callback: () => void) => {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      localQueryResult: () => read(getFunctionName(query), args),
      localQueryLogs: () => undefined,
      journal: () => undefined,
    }),
    query: (query: FunctionReference<"query">, args: Args = {}) => track(run.query(getFunctionName(query), args)),
    mutation: (mutation: FunctionReference<"mutation">, args: Args = {}) => mutate(getFunctionName(mutation), args),
    action: (action: FunctionReference<"action">, args: Args = {}) => track(run.mutation(getFunctionName(action), args)),
    connectionState: () => ({ isWebSocketConnected: connected, hasEverConnected: true, hasInflightRequests: false, timeOfOldestInflightRequest: null, connectionCount: 1, connectionRetries: 0, inflightMutations: 0, inflightActions: 0 }),
    subscribeToConnectionState: (callback: () => void) => {
      connectionListeners.add(callback);
      return () => connectionListeners.delete(callback);
    },
  };

  return {
    client: client as unknown as ConvexReactClient,
    refresh,
    /** A new page load: nothing read so far is kept, so every reader starts from loading. */
    forget: () => {
      cache.clear();
      notify();
    },
    /**
     * Answers one function differently from now on (reads re-render at once). `next` reaches the
     * database. Returns the undo.
     */
    override<F extends FunctionReference<"query" | "mutation">>(ref: F, answer: Override<F>) {
      const name = getFunctionName(ref);
      overrides.set(name, answer as unknown as (args: Args, next: (args: Args) => unknown) => unknown);
      notify();
      return () => {
        overrides.delete(name);
        notify();
      };
    },
    /** The live connection drops or comes back (useConvexConnectionState). */
    setConnected(next: boolean) {
      connected = next;
      connectionListeners.forEach((fn) => fn());
    },
  };
}

/** One page of rows as a paginated query answers it, for overrides. */
export function pageOf<T>(rows: T[], { isDone = true, continueCursor = "" }: { isDone?: boolean; continueCursor?: string } = {}) {
  return { page: rows, isDone, continueCursor };
}

/**
 * A canned preview backend (components/checkout/fixture-backend) behind a test client, so a test can
 * override one answer and re-read with `refresh`.
 */
export function overCanned<B extends CheckoutBackend & { client: ConvexReactClient }>(canned: B) {
  const convex = createTestConvex({
    query: (name, args) => canned.client.query(makeFunctionReference<"query">(name), args),
    mutation: (name, args) => canned.client.mutation(makeFunctionReference<"mutation">(name), args),
  });
  return { ...canned, ...convex };
}

/** The test's Convex client, and the commerce readers and returns desk when the fixture has them. */
export function FixtureProvider({ backend, children }: { backend: { client: ConvexReactClient } & CheckoutBackend; children?: ReactNode }) {
  return createElement(ConvexProvider, { client: backend.client }, createElement(CheckoutBackendProvider, { backend: backend as CheckoutBackend } as ComponentProps<typeof CheckoutBackendProvider>, children));
}
