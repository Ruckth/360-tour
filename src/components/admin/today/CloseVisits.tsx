import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useMutation } from "convex/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { staffDateTime } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { useRead } from "./use-read";

type Row = NonNullable<FunctionReturnType<typeof api.services.admin.unclosedVisits>["rows"]>[number];
type Mark = "completed" | "no_show";

/**
 * Visits whose day has passed and nobody closed. Each is marked by the same step as in the appointment itself, one at
 * a time, so one that somebody changed meanwhile is left out and named while the rest go through. Nothing is picked
 * for a visit that isn't paid, and nothing happens without Confirm.
 */
export function CloseVisits({ today, onSkipped }: { today: string; onSkipped: (text: string) => void }) {
  const read = useRead(api.services.admin.unclosedVisits, { today, list: true });
  const mark = useMutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus);
  // What was on screen is what gets marked: a change made since is refused by its revision, not written over.
  const [seen, setSeen] = useState<Row[] | null>(null);
  const [picked, setPicked] = useState<Partial<Record<Id<"appointments">, Mark | null>>>({});
  const [busy, setBusy] = useState(false);
  const rows = read.data?.rows;
  if (rows && seen === null) setSeen(rows);
  if (read.failed) {
    return <p className="flex flex-wrap items-center gap-x-2 text-sm"><span role="alert">Could not list them.</span><Button variant="ghost" className="min-h-11" onClick={read.again}>Try again</Button></p>;
  }
  if (!seen || !rows) return <Skeleton className="h-11 w-full" />;
  const list = seen.filter((row) => rows.some((live) => live._id === row._id));
  const choiceOf = (row: Row) => picked[row._id] !== undefined ? picked[row._id] : row.paid ? "completed" : null;
  const chosen = list.flatMap((row) => { const to = choiceOf(row); return to ? [{ row, to }] : []; });

  async function confirm(section: Element | null) {
    setBusy(true);
    onSkipped("");
    const skipped: string[] = [];
    for (const { row, to } of chosen) {
      try {
        await mark({ appointmentId: row._id, status: to, expectedRevision: row.revision });
      } catch (error) {
        skipped.push(`${row.guestName} (${errorText(error, "could not be saved")})`);
      }
    }
    if (skipped.length) onSkipped(`Left as they were: ${skipped.join("; ")}`);
    setPicked({});
    setSeen(null);
    setBusy(false);
    // The button went with its line, or was off while it saved: the keyboard stays with the list.
    if (document.activeElement === document.body) section?.querySelector<HTMLElement>("h2")?.focus();
  }

  return (
    <div className="grid gap-1">
      <ul className="divide-y divide-border">
        {list.map((row) => (
          <li key={row._id} className="flex flex-wrap items-center gap-x-3 py-1">
            <p className="min-w-40 flex-1 text-sm [overflow-wrap:anywhere]">
              <span className="font-medium">{row.guestName}</span>
              <span className="block text-xs text-muted-foreground">{row.service} · {staffDateTime(row.start)}{row.paid ? " · paid" : ""}</span>
            </p>
            <div role="group" aria-label={row.guestName} className="flex gap-1">
              {/* A treatment that was started cannot become a no-show. */}
              {(row.status === "in_service" ? ["completed"] as const : ["completed", "no_show"] as const).map((to) => (
                <Button
                  key={to} variant="ghost" disabled={busy} aria-pressed={choiceOf(row) === to}
                  className={cn("min-h-11 min-w-16", choiceOf(row) === to && "bg-muted font-semibold underline underline-offset-4")}
                  onClick={() => setPicked((current) => ({ ...current, [row._id]: choiceOf(row) === to ? null : to }))}
                >
                  {to === "completed" ? "Done" : "No-show"}
                </Button>
              ))}
            </div>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Looks back {read.data!.days} days.{read.data!.more ? " There are more: these show first." : ""}</p>
      <Button className="min-h-11 justify-self-start" disabled={busy || !chosen.length} onClick={(event) => void confirm(event.currentTarget.closest("section"))}>
        {busy ? "Saving…" : chosen.length ? `Confirm ${chosen.length} ${chosen.length === 1 ? "visit" : "visits"}` : "Pick Done or No-show"}
      </Button>
    </div>
  );
}
