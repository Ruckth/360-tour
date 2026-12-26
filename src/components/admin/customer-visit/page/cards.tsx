import { Suspense } from "react";
import type { VisitCard, VisitCardId } from "convex/shared/visitActivities";
import { VISIT_CARDS } from "convex/shared/visitActivities";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { cn } from "@/lib/utils";
import type { VisitCardProps } from "../types";
import { lazyPart, type LazyPart } from "../load/lazy-part";

/** Every card of the visit page, each loaded on its own. Complete: the owner of a card only edits its file. */
export const CARDS: Record<VisitCardId, LazyPart<VisitCardProps>> = {
  body: lazyPart(() => import("../massage/BodyMapCard")),
  hist: lazyPart(() => import("../massage/HistoryCard")),
  cross: lazyPart(() => import("../massage/HealthNoteCard")),
  prefs: lazyPart(() => import("../massage/PreferencesCard")),
  pack: lazyPart(() => import("../massage/SessionsCard")),
  nums: lazyPart(() => import("../health/NumbersCard")),
  scan: lazyPart(() => import("../health/ScanCard")),
  lab: lazyPart(() => import("../health/BloodTestCard")),
  plan: lazyPart(() => import("../health/PlanCard")),
  cmp: lazyPart(() => import("../views/ComparePhotosCard")),
  stay: lazyPart(() => import("../stay/StayCard")),
  due: lazyPart(() => import("../stay/BalanceCard")),
  files: lazyPart(() => import("../files/FilesCard")),
};

/** One card with its own loading and error state, so a card that fails never takes the page down. Another visit tries again by itself. */
export function VisitCardSlot({ card, ...props }: Omit<VisitCardProps, "view"> & { card: Pick<VisitCard, "id" | "view"> }) {
  const Card = CARDS[card.id];
  const { label } = VISIT_CARDS[card.id];
  return (
    <InlineErrorBoundary message={`Couldn't show ${label}.`} resetKey={`${props.customerId ?? ""}:${props.visit.key}`}>
      <Suspense fallback={<SkeletonRows label={`Loading ${label}`} rows={2} />}>
        {/* "Hide empty cards": a card with nothing in it and nothing to add marks itself and takes no place. */}
        <div className={cn(props.visit.hideEmpty ? "contents has-[[data-empty-card]]:hidden" : "contents", card.id === "cross" && "visible")}><Card {...props} view={card.view} /></div>
      </Suspense>
    </InlineErrorBoundary>
  );
}
