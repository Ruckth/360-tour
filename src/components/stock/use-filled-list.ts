import { useEffect, useState } from "react";
import { STOCK_PAGE_SIZE } from "./stock-format";

/** Pages one step loads by itself, whatever they hold: each stays subscribed, so its reads repeat on every change. */
const STEP_PAGES = 6;

/**
 * Keeps a filtered list loading until it holds `target` more rows or the list ends: the server filters after paging, so
 * a page can come back short or empty while later ones still have rows. A step stops after a few pages (`paused`) and
 * waits for `more`, which starts the next step. `looking` while it loads by itself.
 */
export function useFilledList({ active, listKey, target = STOCK_PAGE_SIZE, count, status, loadMore }: {
  active: boolean;
  /** Changes with the list's own arguments, which starts it over. */
  listKey: string;
  target?: number;
  count: number;
  status: "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";
  loadMore: (numItems: number) => void;
}) {
  const [step, setStep] = useState({ listKey, status, from: 0, pages: 0 });
  if (step.listKey !== listKey) setStep({ listKey, status, from: 0, pages: 0 });
  else if (step.status !== status) {
    const landed = step.status === "LoadingMore" && status === "CanLoadMore";
    setStep({ ...step, status, pages: step.pages + (landed ? 1 : 0) });
  }
  const short = active && status === "CanLoadMore" && count < step.from + target;
  const paused = short && step.pages >= STEP_PAGES;
  useEffect(() => {
    if (short && !paused) loadMore(STOCK_PAGE_SIZE);
  }, [short, paused, count, step.pages, loadMore]);
  return {
    looking: active && (status === "LoadingMore" || (short && !paused)),
    paused,
    more: () => setStep((current) => ({ ...current, from: count, pages: 0 })),
  };
}
