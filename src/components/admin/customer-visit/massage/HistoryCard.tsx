import { useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/shared/format/dates";
import { CardShell } from "../health/ui/common";
import type { VisitCardProps } from "../types";
import MapWords from "./pieces/MapWords";
import { useEarlier } from "./pieces/use-last";

const FIRST = 3;

/** The words only: capitals, commas and full stops don't make it another note. */
const words = (text: string) => text.toLocaleLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

/** The visits before this one: what was written and marked, without a tap. */
export default function HistoryCard({ visit, customerId, permissions }: VisitCardProps) {
  const earlier = useEarlier(visit, customerId, permissions);
  const [all, setAll] = useState(false);
  if (!permissions.includes("care") || !customerId) return null;
  if (earlier && !earlier.visits.length && visit.hideEmpty) return null;
  return (
    <CardShell title="Last visits">
      {!earlier ? <SkeletonRows label="Loading last visits" rows={3} /> : !earlier.visits.length ? <p className="text-sm text-muted-foreground">No earlier visits.</p> : (
        <>
          <ul className="grid min-w-0 divide-y divide-border">
            {earlier.visits.slice(0, all ? undefined : FIRST).map((item) => {
              const note = item.note && [item.note.quick.join(", "), item.note.text].filter(Boolean).join(". ");
              /** Each thing is said once: the booking's words only when they are not the note again. */
              const booking = item.booking && words(item.booking) !== words(note ?? "") ? item.booking : null;
              return (
                <li key={item.visitId ?? item.key} className="grid min-w-0 gap-1 py-2 first:pt-0 last:pb-0">
                  <p className="text-sm font-semibold">{formatDate(item.date)}</p>
                  {note ? <p className="whitespace-pre-wrap break-words text-sm">{note}</p> : booking ? null : <p className="text-sm text-muted-foreground">{earlier.everyNote ? "No note" : "No note you can read"}</p>}
                  {booking ? <p className="whitespace-pre-wrap break-words text-sm"><span className="text-muted-foreground">From the booking: </span>{booking}</p> : null}
                  {item.map?.mapped ? <MapWords spots={item.map.spots} /> : null}
                  <p className="text-xs text-muted-foreground">{[item.what, item.withName, item.map?.pressure && `${item.map.pressure} pressure`, item.map?.scent].filter(Boolean).join(" · ")}</p>
                </li>
              );
            })}
          </ul>
          {earlier.visits.length > FIRST ? (
            <Button type="button" size="sm" variant="ghost" className="min-h-11 justify-self-start" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `Show ${earlier.visits.length - FIRST} more`}
            </Button>
          ) : null}
        </>
      )}
    </CardShell>
  );
}
