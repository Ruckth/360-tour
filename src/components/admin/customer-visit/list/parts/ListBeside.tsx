import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { Suspense, useState, type ReactNode } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { useIsMobile } from "@/hooks/use-mobile";
import { lazyPart } from "../../load/lazy-part";
import { OpenVisitContext } from "../open-visit";

const TodayList = lazyPart(() => import("./TodayList"));
const TodayStrip = lazyPart(() => import("./TodayStrip"));

/** On a wide screen today's list stays beside the customer; narrower screens have it as a row on top. */
export default function ListBeside({ visit, children }: { visit?: string; children: ReactNode }) {
  const narrow = useIsMobile(1280);
  const mine = useQuery(api.visits.access.mine, {});
  const listed = !!mine?.permissions.length;
  const [shown, setShown] = useState<string>();
  const current = shown ?? visit;
  // The same two places at every width: the page is never drawn anew when the list comes or goes, so what
  // was typed on it stays through a turned tablet or a resized window.
  return (
    <div className={listed && !narrow ? "flex items-start" : "contents"}>
      {listed && !narrow ? (
        <aside aria-label="Today’s visits" className="sticky top-0 max-h-dvh w-64 shrink-0 overflow-y-auto border-r border-border p-2 [scrollbar-gutter:stable] [scrollbar-width:thin]">
          <InlineErrorBoundary message="Couldn't load today." resetKey="beside">
            <Suspense><TodayList permissions={mine.permissions} current={current} beside /></Suspense>
          </InlineErrorBoundary>
        </aside>
      ) : null}
      <div className={listed && !narrow ? "min-w-0 flex-1" : "contents"}>
        {listed && narrow ? (
          <InlineErrorBoundary message="Couldn't load today." resetKey="strip">
            <Suspense fallback={<div className="h-[calc(3.75rem+1px)]" />}><TodayStrip current={current} /></Suspense>
          </InlineErrorBoundary>
        ) : null}
        <OpenVisitContext.Provider value={setShown}>{children}</OpenVisitContext.Provider>
      </div>
    </div>
  );
}
