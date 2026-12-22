import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import type { CountLine } from "./count-display";
import type { CountCopy } from "./count-errors";
import { STOCK_PAGE_SIZE } from "./stock-format";
import { useLoadAhead } from "./use-load-ahead";

type LineStatus = "pending" | "counted" | "recount" | undefined;
export type CountLinePages = {
  key: string;
  results: CountLine[];
  status: "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted" | "Failed";
  loadMore: () => void;
};
type Publish = (next: CountLinePages) => void;

const NOTHING: CountLine[] = [];
const noMore = () => {};
const same = (a: CountLinePages | null, b: CountLinePages) =>
  a !== null && a.key === b.key && a.status === b.status
  && a.results.length === b.results.length && a.results.every((line, index) => line === b.results[index]);

/** Per list: how many rows it had, and how many to load again after a failed page (a retry starts at the first). */
type Reach = RefObject<Record<string, { rows: number; again: number }>>;
const reachOf = (reach: Reach, key: string) => (reach.current[key] ??= { rows: 0, again: 0 });

/** What `CountLinePager` loaded for the list named `key`; loading until it says otherwise. */
export function useCountLinePages(key: string) {
  const [pages, setPages] = useState<CountLinePages | null>(null);
  const publish = useCallback<Publish>((next) => setPages((current) => (same(current, next) ? current : next)), []);
  const current: CountLinePages = pages?.key === key ? pages : { key, results: NOTHING, status: "LoadingFirstPage", loadMore: noMore };
  return [current, publish] as const;
}

type PagerProps = {
  t: CountCopy; branchId: Id<"branches">; sessionId: Id<"stockCountSessions">; status: LineStatus;
  /** Names the list; a new one starts from the top. */
  listKey: string;
  /** Items on screen. */
  rows: number;
  /** Loads before the end of the list comes into view; off while a search narrows what is loaded. */
  ahead: boolean;
  onPages: Publish;
};

/**
 * Loads a count sheet's lines, 25 at a time, and hands them to the sheet. It is its own part so that a page that
 * fails takes down only this strip under the list: the rows, the numbers typed in them and what waits to be saved
 * stay, with a way to try again.
 */
export function CountLinePager(props: PagerProps) {
  const { t, listKey, onPages } = props;
  const reach: Reach = useRef({});
  return (
    <InlineErrorBoundary
      message={t("sheet.loadFailed")} resetKey={listKey}
      renderFallback={(retry) => <LoadFailed t={t} listKey={listKey} reach={reach} onPages={onPages} onRetry={retry} />}
    >
      <Pager key={listKey} {...props} reach={reach} />
    </InlineErrorBoundary>
  );
}

function Pager({ t, branchId, sessionId, status, listKey, rows, ahead, onPages, reach }: PagerProps & { reach: Reach }) {
  const lines = usePaginatedQuery(
    api.commerce.stockCount.countLines,
    { branchId, sessionId, ...(status ? { status } : {}) },
    { initialNumItems: STOCK_PAGE_SIZE },
  );
  const { results } = lines;
  const latest = useRef(lines.loadMore);
  useEffect(() => { latest.current = lines.loadMore; });
  const load = useCallback(() => latest.current(STOCK_PAGE_SIZE), []);
  useEffect(() => onPages({ key: listKey, results, status: lines.status, loadMore: load }), [onPages, listKey, results, lines.status, load]);
  // As far as before the failure, so the rows kept from then don't stay as they were.
  useEffect(() => {
    if (lines.status === "LoadingFirstPage" || lines.status === "LoadingMore") return;
    const far = reachOf(reach, listKey);
    if (lines.status === "CanLoadMore" && results.length < far.again) load();
    else Object.assign(far, { rows: results.length, again: 0 });
  }, [reach, listKey, lines.status, results.length, load]);
  const strip = useLoadAhead({ ready: ahead && lines.status === "CanLoadMore", loaded: results.length, rows, load });
  if (lines.status !== "CanLoadMore" && lines.status !== "LoadingMore") return null;
  return (
    <div ref={strip} className="flex justify-center">
      <Button type="button" variant="outline" className="min-h-11" disabled={lines.status === "LoadingMore"} onClick={load}>{t("sheet.loadMore")}</Button>
    </div>
  );
}

function LoadFailed({ t, listKey, reach, onPages, onRetry }: { t: CountCopy; listKey: string; reach: Reach; onPages: Publish; onRetry: () => void }) {
  useEffect(() => {
    const far = reachOf(reach, listKey);
    far.again = Math.max(far.again, far.rows);
  }, [reach, listKey]);
  // Loading "more" from here is the retry.
  const retry = useRef(onRetry);
  useEffect(() => { retry.current = onRetry; });
  useEffect(() => onPages({ key: listKey, results: NOTHING, status: "Failed", loadMore: () => retry.current() }), [onPages, listKey]);
  return (
    <Callout
      tone="danger" role="alert"
      action={(
        // A count box in use keeps the focus: Next's wait goes on, the keyboard stays and nothing moves under the tap.
        <Button
          type="button" size="sm" variant="outline" className="min-h-11" onClick={onRetry}
          onPointerDown={(event) => event.preventDefault()} onMouseDown={(event) => event.preventDefault()}
        >
          {t("save.retry")}
        </Button>
      )}
    >
      {t("sheet.loadFailed")}
    </Callout>
  );
}
