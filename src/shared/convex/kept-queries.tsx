import { useConvex, usePaginatedQuery, useQuery, type ConvexReactClient, type OptionalRestArgsOrSkip, type PaginatedQueryArgs, type PaginatedQueryReference } from "convex/react";
import { getFunctionName, type FunctionArgs, type FunctionReference, type OptionalRestArgs } from "convex/server";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { firstPage } from "./first-page";
import { useQueryStatus } from "./use-query-status";

/** Long enough to look something up on another page and come back; short enough that few changes are re-read for nobody. */
export const KEEP_MS = 2 * 60_000;
/** About five pages. Over it, what was left longest ago goes first. */
export const KEEP_LIMIT = 40;
/** What is asked just before a page opens waits this long for that page. */
const EARLY_MS = 10_000;
/** One-off reports in memory, and how long one may still stand in while it is read again. */
const ANSWER_LIMIT = 6, ANSWER_MS = 30 * 60_000;

type Query = FunctionReference<"query">;
type Keep = <Q extends Query>(query: Q, args: OptionalRestArgs<Q>, ms?: number) => void;
type Hold = { until: number; drop: () => void };
type Answers = Map<string, { at: number; value: unknown }>;

const KeepContext = createContext<{ keep: Keep; answers: Answers } | null>(null);

/** Subscribes until `ms` passes, the read fails, or `drop` is called. */
function hold<Q extends Query>(client: ConvexReactClient, query: Q, args: OptionalRestArgs<Q>, ms: number, onDrop: (hold: Hold) => void): Hold | null {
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
  const timer = setTimeout(drop, ms);
  const held: Hold = { until: Date.now() + ms, drop };
  function drop() {
    clearTimeout(timer);
    stop();
    onDrop(held);
  }
  return held;
}

/**
 * Owns the reads that `useKeptQuery` keeps after a page closes, those asked before a page opens (`useAskBeforePage`) and the
 * last one-off reports. Mount it inside the sign-in gate, for one session: when it unmounts, everything is dropped at
 * once, so the next person on a shared tablet never starts from it. `scope`: whom and where it is all for (their rights,
 * the branch); another scope drops everything before the next page draws. `off`: for someone whose access to a customer
 * ends by the clock (a new day, the end of a treatment), which no change in the database announces: nothing is held or
 * asked early, and what was held is dropped.
 */
export function KeptQueriesProvider({ children, off = false, scope = "" }: { children?: ReactNode; off?: boolean; scope?: string }) {
  const client = useConvex();
  const kept = useRef(new Map<string, Hold>());
  const open = useRef(false);
  const [answers] = useState<Answers>(() => new Map());
  useLayoutEffect(() => {
    const holds = kept.current;
    const dropAll = () => {
      for (const { drop } of [...holds.values()]) drop();
      answers.clear();
    };
    open.current = !off;
    if (off) dropAll();
    return () => {
      // First, so a page closing with this provider isn't kept after the loop below.
      open.current = false;
      dropAll();
    };
  }, [client, off, scope, answers]);
  const keep = useCallback<Keep>((query, args, ms = KEEP_MS) => {
    if (!open.current) return;
    const holds = kept.current, key = `${getFunctionName(query)} ${JSON.stringify(args[0] ?? {})}`, before = holds.get(key);
    if (before && before.until >= Date.now() + ms) return;
    const held = hold(client, query, args, ms, (gone) => { if (holds.get(key) === gone) holds.delete(key); });
    // After the new hold, so the subscription never ends in between.
    before?.drop();
    if (!held) return;
    holds.set(key, held);
    if (holds.size > KEEP_LIMIT) holds.values().next().value?.drop();
  }, [client]);
  const value = useMemo(() => ({ keep, answers }), [keep, answers]);
  return <KeepContext.Provider value={value}>{children}</KeepContext.Provider>;
}

/**
 * Asks before the page that shows it opens: a pointer on its link, a finger going down. The page then finds the answer, or
 * at least the question on its way. Only for reads the person may make, with exactly the arguments of that page, and never
 * for one that puts something on record.
 */
export type AskEarly = <Q extends Query>(query: Q, args: FunctionArgs<Q>) => void;
export function useAskBeforePage(): (ms?: number) => AskEarly {
  const keep = useContext(KeepContext)?.keep;
  return useCallback((ms = EARLY_MS) => (query, args) => keep?.(query, [args] as never, ms), [keep]);
}

/**
 * Asks now for what a part of this page reads once another answer lets it draw, such as whether the page is this person's:
 * both come in one wait. Works without a `KeptQueriesProvider`. Nothing shows from it: a read the server refuses is let go,
 * so the part itself asks anew and says why. `questions` must be the same function until what it asks changes; null: nothing.
 */
export function useAskAlongside(questions: ((ask: AskEarly) => void) | null) {
  const client = useConvex();
  useEffect(() => {
    if (!questions) return;
    const holds = new Set<Hold>();
    questions((query, args) => {
      const held = hold(client, query, [args] as never, KEEP_MS, (gone) => holds.delete(gone));
      if (held) holds.add(held);
    });
    return () => { for (const { drop } of [...holds]) drop(); };
  }, [client, questions]);
}

/**
 * The last answers of a report that is read once instead of followed: shown at once on return while it is read again.
 * Whoever shows one says from when it is. Without a `KeptQueriesProvider` nothing is kept.
 */
export function useKeptAnswers<T>(name: string) {
  const answers = useContext(KeepContext)?.answers;
  return useMemo(() => ({
    get(key: string) {
      const found = answers?.get(`${name} ${key}`);
      return found && found.at > Date.now() - ANSWER_MS ? found.value as T : undefined;
    },
    set(key: string, value: T) {
      if (!answers) return;
      answers.delete(`${name} ${key}`);
      answers.set(`${name} ${key}`, { at: Date.now(), value });
      if (answers.size > ANSWER_LIMIT) answers.delete(answers.keys().next().value!);
    },
  }), [answers, name]);
}

/** Keeps the last read a page showed when it closes. Reads it moved on from (an earlier month or search) are not kept. */
export function useKeepAfterClose<Q extends Query>(query: Q, args: OptionalRestArgsOrSkip<Q>) {
  const keep = useContext(KeepContext)?.keep;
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
 * changes, so leave out reads that are large or change with every sale. Without a `KeptQueriesProvider` it is plain `useQuery`.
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

/**
 * `usePaginatedQuery` whose first page is kept as `useKeptQuery` keeps its read. Later pages are asked again when someone
 * scrolls on.
 */
export function useKeptPaginatedQuery<Q extends PaginatedQueryReference>(query: Q, args: PaginatedQueryArgs<Q> | "skip", options: { initialNumItems: number }) {
  useKeepAfterClose(query, [args === "skip" ? args : firstPage(args, options.initialNumItems)] as never);
  return usePaginatedQuery(query, args, options);
}
