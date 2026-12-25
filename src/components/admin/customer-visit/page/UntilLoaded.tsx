import { useEffect, useRef, useState, type ReactNode } from "react";

/** Shown at the latest after this, so a part that never finishes loading hides nothing for long. */
const LATEST_MS = 2000;
/** Quiet for this long with no placeholder left: one part's placeholder can follow another's. */
const QUIET_MS = 150;

/**
 * What is under the open step, unseen until the step and the cards have loaded once, so nothing that is
 * already on screen is pushed down or changes height under a finger. It is drawn all the while, so its
 * reads run alongside. Loading placeholders (SkeletonRows marks itself `data-loading`) say when. Whatever
 * is an alert shows at once, as does what cards.tsx marks `visible` (the health check's rule).
 */
export default function UntilLoaded({ children }: { children: ReactNode }) {
  const own = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (shown) return;
    const page = own.current!.parentElement!;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const show = () => setShown(true);
    const look = () => {
      clearTimeout(quiet);
      if (!page.querySelector("[data-loading]")) quiet = setTimeout(show, QUIET_MS);
    };
    const observer = new MutationObserver(look);
    observer.observe(page, { subtree: true, childList: true });
    const latest = setTimeout(show, LATEST_MS);
    look();
    return () => { observer.disconnect(); clearTimeout(quiet); clearTimeout(latest); };
  }, [shown]);
  return <div ref={own} className={shown ? "contents" : "invisible contents [&_[role=alert]]:visible"}>{children}</div>;
}
