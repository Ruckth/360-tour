import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useCallback, useEffect, useRef, useState } from "react";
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
  return (
    <InlineErrorBoundary
      message={t("sheet.loadFailed")} resetKey={listKey}
      renderFallback={(retry) => <LoadFailed t={t} listKey={listKey} onPages={onPages} onRetry={retry} />}
    >
      <Pager key={listKey} {...props} />
    </InlineErrorBoundary>
  );
}

function Pager({ t, branchId, sessionId, status, listKey, rows, ahead, onPages }: PagerProps) {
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
  const strip = useLoadAhead({ ready: ahead && lines.status === "CanLoadMore", loaded: results.length, rows, load });
  if (lines.status !== "CanLoadMore" && lines.status !== "LoadingMore") return null;
  return (
    <div ref={strip} className="flex justify-center">
      <Button type="button" variant="outline" className="min-h-11" disabled={lines.status === "LoadingMore"} onClick={load}>{t("sheet.loadMore")}</Button>
    </div>
  );
}

function LoadFailed({ t, listKey, onPages, onRetry }: { t: CountCopy; listKey: string; onPages: Publish; onRetry: () => void }) {
  // Loading "more" from here is the retry.
  const retry = useRef(onRetry);
  useEffect(() => { retry.current = onRetry; });
  useEffect(() => onPages({ key: listKey, results: NOTHING, status: "Failed", loadMore: () => retry.current() }), [onPages, listKey]);
  return (
    <Callout tone="danger" role="alert" action={<Button type="button" size="sm" variant="outline" className="min-h-11" onClick={onRetry}>{t("save.retry")}</Button>}>
      {t("sheet.loadFailed")}
    </Callout>
  );
}
