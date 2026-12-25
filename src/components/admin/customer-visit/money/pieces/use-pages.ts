import { useQueries } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import type { Value } from "convex/values";
import { useMemo, useState } from "react";
import { useForToday } from "@/components/admin/customers/use-for-today";
import type { TransactionFilter } from "@/components/admin/customers/customer-transactions";

/** How many pages are read by themselves, for search, sort and matching papers; "Show older" goes on past it. */
export const MAX_PAGES = 10;

/**
 * Pages of one list, kept together so the whole of it can be searched and sorted. Each page's cursor
 * follows the page before it as that changes, so a new row never drops one between two pages.
 */
function useChain<Page extends { next: string | null }>(scope: string, build: (cursor: string | null) => Parameters<typeof useQueries>[0][string]) {
  const [state, setState] = useState<{ scope: string; cursors: (string | null)[] }>({ scope, cursors: [null] });
  const cursors = state.scope === scope ? state.cursors : [null];
  const key = JSON.stringify(cursors);
  const queries = useMemo(() => Object.fromEntries((JSON.parse(key) as (string | null)[]).map((cursor, index) => [String(index), build(cursor)])),
    // `build` is made again each render from `scope`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scope, key]);
  const results = useQueries(queries);
  const pages: Page[] = [];
  let error: Error | null = null;
  for (let index = 0; index < cursors.length; index++) {
    const result = results[String(index)];
    if (result instanceof Error) error = result;
    if (result === undefined || result instanceof Error) break;
    pages.push(result as Page);
  }
  // A page whose predecessor now ends elsewhere reads again from there.
  const wanted = cursors.map((cursor, index) => index === 0 ? null : pages[index - 1]?.next ?? cursor).filter((cursor, index) => index === 0 || pages[index - 1] === undefined || pages[index - 1].next !== null);
  if (JSON.stringify(wanted) !== key) setState({ scope, cursors: wanted });
  const last = pages.at(-1);
  const loading = pages.length < cursors.length && !error;
  const more = () => { if (last?.next && !loading) setState({ scope, cursors: [...cursors, last.next] }); };
  return { pages, loading, error, more, hasMore: Boolean(last?.next), full: cursors.length >= MAX_PAGES };
}

type FeedPage = FunctionReturnType<typeof api.pos.customerMoney.transactions>;
export function useFeed(customerId: Id<"customers">, filter: TransactionFilter, today: string) {
  const kind = filter === "all" ? null : filter;
  const chain = useChain<FeedPage>(`${customerId}:${filter}:${today}`, (cursor) => ({ query: api.pos.customerMoney.transactions, args: { customerId, cursor, kind, today } as Record<string, Value> }));
  const seen = new Set<string>();
  const rows = chain.pages.flatMap((page) => page.rows).filter((row) => !seen.has(row.key) && seen.add(row.key));
  const about = new Map(chain.pages.flatMap((page) => page.about ?? []).map((one) => [one.key, one]));
  return { ...chain, rows, about, partial: chain.pages.some((page) => page.partial) };
}

type PaperPage = FunctionReturnType<typeof api.pos.taxDocuments.list>;
export function usePapers(customerId: Id<"customers">) {
  const asked = useForToday({ customerId, limit: 30 });
  const chain = useChain<PaperPage>(`${customerId}:${asked.seenOn}`, (after) => ({ query: api.pos.taxDocuments.list, args: { ...asked, ...(after ? { after } : {}) } as Record<string, Value> }));
  return { ...chain, papers: chain.pages.flatMap((page) => page.papers), defaults: chain.pages[0]?.defaults };
}
