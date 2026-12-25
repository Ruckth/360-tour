import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { Suspense } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { ButtonLink } from "@/components/ui/button";
import { formatDate } from "@/shared/format/dates";
import { CardShell } from "../health/ui/common";
import BodyFigure from "../massage/pieces/BodyFigure";
import MapWords from "../massage/pieces/MapWords";
import { lastOf, useEarlier } from "../massage/pieces/use-last";
import type { VisitData } from "../types";
import { VisitCardSlot } from "./cards";
import { useBlankColumns } from "./use-blank-columns";
import PastForms from "./PastForms";
import { VISIT_PARTS } from "./parts";
import { day } from "./visit-status";
import { customerVisitPath } from "./visit-links";

type Props = { visit: VisitData; customerId: Id<"customers">; permissions: readonly CustomerPermission[] };

/**
 * A customer with no visit today: when they last came, Book again, and what to know from before, to read.
 * `visit` is their newest one; its record opens from the date.
 */
export default function NoVisitToday({ visit, customerId, permissions }: Props) {
  const grid = useBlankColumns();
  const card = (id: string) => visit.cards.find((item) => item.id === id);
  const reads = permissions.includes("care") || permissions.includes("treat");
  const column = (ids: readonly string[]) => ids.flatMap((id) => {
    const found = card(id);
    if (!found) return [];
    if (id === "body" || id === "prefs") {
      return reads ? [<InlineErrorBoundary key={id} message="Couldn't show what was chosen before." resetKey={visit.key}><LastTime show={id} visit={visit} customerId={customerId} permissions={permissions} /></InlineErrorBoundary>] : [];
    }
    return [<VisitCardSlot key={id} card={found} visit={visit} customerId={customerId} permissions={permissions} />];
  });
  return (
    <div className="grid min-w-0 gap-4">
      <section aria-label="No booking today" className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4">
        <div className="grid min-w-0 gap-0.5">
          <h2 className="text-base font-semibold">No booking today</h2>
          <ButtonLink href={customerVisitPath(customerId, { visit: visit.key })} variant="link" className="h-auto min-h-11 justify-self-start p-0 text-muted-foreground pointer-coarse:min-h-11">
            {`${visit.status === "completed" ? "Last" : "Last booked"} ${visit.activityName.toLowerCase()}: ${day(visit.date)}`}
          </ButtonLink>
        </div>
        <Suspense fallback={null}><VISIT_PARTS.BookAgain visit={visit} customerId={customerId} permissions={permissions} onClose={() => {}} /></Suspense>
      </section>
      <div className="@container min-w-0">
        <div ref={grid} className="grid min-w-0 items-start gap-4 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] has-[>[data-blank]]:grid-cols-1">
          <div className="grid min-w-0 content-start gap-4 data-blank:hidden">{column(["body", "prefs"])}</div>
          <div className="grid min-w-0 content-start gap-4 data-blank:hidden">{column(["hist", "pack", "files"])}</div>
        </div>
      </div>
      <PastForms customerId={customerId} permissions={permissions} />
    </div>
  );
}

/** The last confirmed body map, or the last pressure and scent. Read only: there is no visit to write on. */
function LastTime({ show, visit, customerId, permissions }: Props & { show: "body" | "prefs" }) {
  const earlier = useEarlier(visit, customerId, permissions);
  const title = show === "body" ? "Body map" : "Pressure and scent";
  if (!earlier) return <CardShell title={title}><SkeletonRows label={`Loading ${title.toLowerCase()}`} rows={2} /></CardShell>;
  const last = lastOf(earlier.visits);
  if (show === "body") {
    const spots = last.map?.map?.spots;
    return (
      <CardShell title={title}>
        {!spots ? <p className="text-sm text-muted-foreground">No body map yet.</p> : (
          <div className="grid min-w-0 gap-2">
            <p className="text-sm text-muted-foreground">{`From ${formatDate(last.map!.date)}`}</p>
            <MapWords spots={spots} />
            <div className="grid max-w-sm grid-cols-[repeat(2,minmax(0,1fr))] gap-2"><BodyFigure side="back" spots={spots} /><BodyFigure side="front" spots={spots} /></div>
          </div>
        )}
      </CardShell>
    );
  }
  const words = [last.pressure && `${last.pressure[0].toUpperCase()}${last.pressure.slice(1)} pressure`, last.scent].filter(Boolean).join(", ");
  return <CardShell title={title}><p className="text-sm">{words || "Nothing chosen yet."}</p></CardShell>;
}
