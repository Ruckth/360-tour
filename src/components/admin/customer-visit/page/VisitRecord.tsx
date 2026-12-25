import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { resortTodayIso } from "convex/shared/time";
import { useQuery } from "convex/react";
import { Suspense } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { staffTime } from "@/shared/format/dates";
import MapWords from "../massage/pieces/MapWords";
import type { VisitData } from "../types";
import { VisitCardSlot } from "./cards";
import PastForms from "./PastForms";
import { VISIT_PARTS } from "./parts";
import { day } from "./visit-status";

type Props = { visit: VisitData; customerId: Id<"customers"> | null; permissions: readonly CustomerPermission[] };

function outcome(step: VisitData["steps"][number], ahead: boolean) {
  const by = step.by && step.at !== null ? ` by ${step.by}, ${staffTime(step.at)}` : "";
  if (step.state === "done") return `Done${by}`;
  if (step.state === "skipped") return `Skipped${by}`;
  if (step.state === "running") return "Not finished";
  return ahead ? "Not yet" : "Not done";
}

/** A visit of another day: what was done, by whom, its forms, note and map. Nothing here asks to be done. */
export default function VisitRecord({ visit, customerId, permissions }: Props) {
  const ahead = visit.date > resortTodayIso();
  const files = visit.cards.find((card) => card.id === "files");
  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-sm text-muted-foreground">{ahead ? `This visit is on ${day(visit.date)}.` : `This visit was on ${day(visit.date)}.`} Changes to the booking are made in the calendar.</p>
      {customerId && permissions.includes("book") ? (
        <Suspense fallback={null}><VISIT_PARTS.BookAgain visit={visit} customerId={customerId} permissions={permissions} onClose={() => {}} /></Suspense>
      ) : null}
      <section aria-label="What was done" className="grid min-w-0 gap-1 rounded-xl border border-border bg-card p-4">
        <h2 className="text-base font-semibold">What was done</h2>
        <ul className="min-w-0 divide-y divide-border">
          {visit.steps.map((step) => (
            <li key={step.id} className="flex min-w-0 flex-wrap justify-between gap-x-4 gap-y-0.5 py-2 text-sm">
              <span className="font-medium">{step.label}</span>
              <span className="text-muted-foreground">{outcome(step, ahead)}</span>
            </li>
          ))}
        </ul>
      </section>
      {visit.appointmentId && (permissions.includes("care") || permissions.includes("treat")) ? (
        <InlineErrorBoundary message="Couldn't show the note and body map." resetKey={visit.key}><Care visit={visit} /></InlineErrorBoundary>
      ) : null}
      {customerId ? <PastForms customerId={customerId} permissions={permissions} date={visit.date} /> : null}
      {files ? <VisitCardSlot card={files} visit={visit} customerId={customerId} permissions={permissions} /> : null}
    </div>
  );
}

/** The saved note (`care`) and body map (`treat` or `care`), as the server lets this person read them. */
function Care({ visit }: { visit: VisitData }) {
  const current = useQuery(api.visits.care.current, { visit: visit.key });
  const note = current?.note, map = current?.map;
  if (!note && !map?.mapped) return null;
  return (
    <section aria-label="Note and body map" className="grid min-w-0 gap-2 rounded-xl border border-border bg-card p-4">
      <h2 className="text-base font-semibold">Note and body map</h2>
      {note ? (
        <div className="grid min-w-0 gap-1 text-sm">
          {note.quick.length ? <p>{note.quick.join(", ")}</p> : null}
          {note.text ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note.text}</p> : null}
          <p className="text-muted-foreground">{`Written by ${note.by}`}</p>
        </div>
      ) : null}
      {map?.mapped ? <MapWords spots={map.spots} /> : null}
    </section>
  );
}
