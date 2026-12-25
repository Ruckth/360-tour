import { useConvex, useQuery, type ConvexReactClient, type OptionalRestArgsOrSkip } from "convex/react";
import type { FunctionReference, OptionalRestArgs } from "convex/server";
import { createContext, useCallback, useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { useQueryStatus } from "./use-query-status";

/** Long enough to look something up on another page and come back; short enough that few changes are re-read for nobody. */
export const KEEP_MS = 2 * 60_000;

type Query = FunctionReference<"query">;
type Keep = <Q extends Query>(query: Q, args: OptionalRestArgs<Q>) => void;

const KeepContext = createContext<Keep | null>(null);

/** Subscribes until `KEEP_MS` passes, the read fails, or the returned function is called. */
function hold<Q extends Query>(client: ConvexReactClient, query: Q, args: OptionalRestArgs<Q>, onDrop: () => void) {
  const watch = client.watchQuery(query, ...args);
  // A kept failure would answer the page's own "Try again" with the old error.
  const failed = () => {
    try {
      watch.localQueryResult();
      return false;
    } catch {
      return true;
    }
  };
  if (failed()) return null;
  const stop = watch.onUpdate(() => { if (failed()) drop(); });
  const timer = setTimeout(drop, KEEP_MS);
  function drop() {
    clearTimeout(timer);
    stop();
    onDrop();
  }
  return drop;
}

/**
 * Owns the reads that `useKeptQuery` keeps after a page closes. Mount it inside the sign-in gate, for one session:
 * when it unmounts, everything kept is dropped at once, so the next person on a shared tablet never starts from it.
 * `off`: for someone whose access to a customer ends by the clock (a new day, the end of a treatment), which no
 * change in the database announces: nothing is held, and what was held is dropped.
 */
export function KeptQueriesProvider({ children, off = false }: { children?: ReactNode; off?: boolean }) {
  const client = useConvex();
  const kept = useRef(new Set<() => void>());
  const open = useRef(false);
  useLayoutEffect(() => {
    const drops = kept.current;
    open.current = !off;
    if (off) for (const drop of [...drops]) drop();
    return () => {
      // First, so a page closing with this provider isn't kept after the loop below.
      open.current = false;
      for (const drop of [...drops]) drop();
    };
  }, [client, off]);
  const keep = useCallback<Keep>((query, args) => {
    if (!open.current) return;
    const drop = hold(client, query, args, () => { if (drop) kept.current.delete(drop); });
    if (drop) kept.current.add(drop);
  }, [client]);
  return <KeepContext.Provider value={keep}>{children}</KeepContext.Provider>;
}

/** Keeps the last read a page showed when it closes. Reads it moved on from (an earlier month or search) are not kept. */
function useKeepAfterClose<Q extends Query>(query: Q, args: OptionalRestArgsOrSkip<Q>) {
  const keep = useContext(KeepContext);
  const last = useRef({ query, args });
  useLayoutEffect(() => { last.current = { query, args }; });
  // A layout cleanup runs before `useQuery` lets go in its own cleanup, so the subscription never ends in between.
  useLayoutEffect(() => () => {
    const { query: closing, args: closingArgs } = last.current;
    if (keep && closingArgs[0] !== "skip") keep(closing, closingArgs as OptionalRestArgs<Q>);
  }, [keep]);
}

/**
 * `useQuery` for a page people leave and come back to: its last read stays live for two minutes after the page
 * closes, so returning draws current data at once instead of waiting for Convex. While kept, it is read again when its data
 * changes, so leave out reads that are large or change with every sale. Paged reads (`usePaginatedQuery`) can't be
 * kept: each mount asks a new question. Without a `KeptQueriesProvider` it is plain `useQuery`.
 */
export function useKeptQuery<Q extends Query>(query: Q, ...args: OptionalRestArgsOrSkip<Q>) {
  useKeepAfterClose(query, args);
  return useQuery(query, ...args);
}

/** `useQueryStatus`, kept as `useKeptQuery` keeps its read. */
export function useKeptQueryStatus<Q extends Query>(query: Q, ...args: OptionalRestArgsOrSkip<Q>) {
  useKeepAfterClose(query, args);
  return useQueryStatus(query, ...args);
}
