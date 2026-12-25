import { useEffect, useRef, useState, type ReactNode } from "react";
import { drawsNothing } from "./use-blank-columns";

/** Shown at the latest after this, so a part that never finishes loading hides nothing for long. */
const LATEST_MS = 2000;
/** Quiet for this long: one part's placeholder can follow another's. */
const QUIET_MS = 50;

const isLoading = (part: Element) => part.matches("[data-loading]") || !!part.querySelector("[data-loading]");

/** Marks the cards nothing can move any more: in each column, those above the first that still loads. */
function showFromTop(box: Element) {
  const columns = [...box.querySelectorAll<HTMLElement>("[data-column]")].map((column) => {
    const cards = [...column.children], loading = cards.findIndex(isLoading);
    return { top: column.offsetTop, whole: loading < 0, loaded: loading < 0 ? cards : cards.slice(0, loading) };
  });
  const below = columns.length > 1 && columns[1]!.top > columns[0]!.top;
  // Side by side, a column that turns out to draw nothing gives its width to the other, which moves every card in it.
  if (!below && !columns.every(({ whole, loaded }) => whole || !loaded.every(drawsNothing))) return;
  for (const { whole, loaded } of columns) {
    for (const card of loaded) card.setAttribute("data-ready", "");
    if (below && !whole) return;
  }
}

/**
 * What is under the open step, unseen until it can no longer move under a finger: first the step has loaded, then
 * each card shows once it and all above it have. It is drawn all the while, so its reads run alongside. Loading
 * placeholders (SkeletonRows marks itself `data-loading`) say when. Whatever is an alert shows at once, as does
 * what cards.tsx marks `visible` (the health check's rule).
 */
export default function UntilLoaded({ children }: { children: ReactNode }) {
  const own = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (shown) return;
    const box = own.current!, page = box.parentElement!;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const show = () => setShown(true);
    const look = () => {
      clearTimeout(quiet);
      const loading = [...page.querySelectorAll("[data-loading]")];
      if (loading.every((part) => box.contains(part))) quiet = setTimeout(loading.length ? () => showFromTop(box) : show, QUIET_MS);
    };
    const observer = new MutationObserver(look);
    observer.observe(page, { subtree: true, childList: true });
    const latest = setTimeout(show, LATEST_MS);
    look();
    return () => { observer.disconnect(); clearTimeout(quiet); clearTimeout(latest); };
  }, [shown]);
  return <div ref={own} className={shown ? "contents" : "invisible contents [&_[data-ready]]:visible [&_[role=alert]]:visible"}>{children}</div>;
}
