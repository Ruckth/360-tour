import type { ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { BUSINESS } from "../sample/resort";

/**
 * A stand-in Convex client: the real convex/react hooks read and write a scene's sample data in memory through it.
 * There is no address and no socket, so a guide cannot reach a server.
 */
type Handler = { name: string; run: (args: never) => unknown };
/** What a query answers with; a paged list answers with all its rows. */
type Answer<F extends FunctionReference<"query">> = FunctionReturnType<F> extends { page: (infer Row)[] } ? Row[] : FunctionReturnType<F>;

/**
 * One stand-in answer, tied to the real function: `answer(api.commerce.stock.access)(() => ({ … }))`. Two calls, so the
 * sample is checked against what that function returns, down to each fixed word.
 */
export const answer = <F extends FunctionReference<"query">>(query: F) =>
  (run: (args: Omit<FunctionArgs<F>, "paginationOpts">) => Answer<F>): Handler => ({ name: getFunctionName(query), run });
/** The same for a save: change the scene's own data, then return what the server would. */
export const write = <F extends FunctionReference<"mutation" | "action">>(save: F) =>
  (run: (args: FunctionArgs<F>) => FunctionReturnType<F>): Handler => ({ name: getFunctionName(save), run });

/** A save takes a moment, as it does in the app. */
const LATENCY_MS = 260;

/** What the menu itself asks for, on every page: the business name and its small counters. */
const MENU = [
  answer(api.settings.settings.publicProfile)(() => ({ businessName: BUSINESS }) as FunctionReturnType<typeof api.settings.settings.publicProfile>),
  answer(api.services.pay.me.available)(() => false),
  answer(api.commerce.purchasing.openHoldCount)(() => ({ count: 0, capped: false })),
  answer(api.messaging.adminChat.queueCounts)(() => ({ waiting: 0 }) as FunctionReturnType<typeof api.messaging.adminChat.queueCounts>),
];

export type SceneClient = ConvexReactClient;
export function createFakeConvex(answers: Handler[], writes: Handler[] = []): SceneClient {
  const queries = new Map([...MENU, ...answers].map(({ name, run }) => [name, run]));
  const saves = new Map(writes.map(({ name, run }) => [name, run]));
  const cache = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  const read = (reference: FunctionReference<"query">, args: Record<string, unknown>) => {
    const name = getFunctionName(reference);
    const { paginationOpts, ...rest } = args;
    const key = JSON.stringify([name, rest]);
    if (!cache.has(key)) {
      const run = queries.get(name);
      if (!run) throw new Error(`This scene has no answer for ${name}`);
      const value = run(rest as never);
      cache.set(key, paginationOpts ? { page: value, isDone: true, continueCursor: "end" } : value);
    }
    return cache.get(key);
  };
  const save = async (reference: FunctionReference<"mutation" | "action">, args: Record<string, unknown> = {}) => {
    const name = getFunctionName(reference);
    const run = saves.get(name);
    if (!run) throw new Error(`This scene does not write ${name}`);
    await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
    const result = run(args as never);
    cache.clear();
    listeners.forEach((listener) => listener());
    return result;
  };
  const client = {
    watchQuery: (reference: FunctionReference<"query">, args: Record<string, unknown> = {}) => ({
      onUpdate: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      localQueryResult: () => read(reference, args),
      journal: () => undefined,
    }),
    query: async (reference: FunctionReference<"query">, args: Record<string, unknown> = {}) => read(reference, args),
    mutation: save,
    action: save,
    connectionState: () => ({ isWebSocketConnected: true, hasEverConnected: true, hasInflightRequests: false }),
    subscribeToConnectionState: () => () => undefined,
  };
  return client as unknown as SceneClient;
}
