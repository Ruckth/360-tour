import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { resortTime24, resortTodayIso } from "convex/shared/time";
import type { FunctionReturnType } from "convex/server";
import { ArrowRight, Heart } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { TONES } from "@/components/admin/status-tones";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { useNow } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";
import { formatDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { stillOpen } from "./use-needs-cover";

/** The days it is about, and who is off; without `staffIds` everybody. */
export type CoverScope = { from: string; to: string; staffIds?: Id<"staff">[] };
export type CoverRow = FunctionReturnType<typeof api.services.cover.coverPlan>["rows"][number];
type Given = { key: string; count: number };

/** Who needs somebody else between these days, and the one press that gives all of them away that can keep their time. */
export function useCover(scope: CoverScope, onGiven: (given: Given) => void) {
  const plan = useQuery(api.services.cover.coverPlan, useForReach(scope)), give = useMutation(api.services.commands.giveToOthers.giveToOthers);
  const { rows } = stillOpen(plan?.rows ?? [], useNow()), easy = rows.filter((row) => row.gives);
  const [saving, setSaving] = useState(false), [error, setError] = useState(""), busy = useRef(false), attempt = useRef<{ what: string; key: string } | null>(null);
  useUnsavedGuard(saving, { search: false });
  return {
    loading: plan === undefined, more: plan?.more ?? false, rows, easy: easy.length, saving, error,
    run: async () => {
      if (busy.current || !easy.length) return;
      const people = easy.map((row) => ({ appointmentId: row.appointmentId, expectedRevision: row.revision, staffId: row.gives! }));
      // One key for one press, also when it is sent again after a lost answer.
      const what = JSON.stringify(people), key = attempt.current?.what === what ? attempt.current.key : crypto.randomUUID();
      attempt.current = { what, key };
      busy.current = true;
      setSaving(true);
      setError("");
      try {
        await give({ key, people });
        onGiven({ key, count: people.length });
      } catch (failure) {
        setError(errorText(failure, "Couldn’t give them to others. Try again."));
      } finally {
        busy.current = false;
        setSaving(false);
      }
    },
  };
}
export type Cover = ReturnType<typeof useCover>;

export const coverMain = ({ easy }: Pick<Cover, "easy">) => `Give ${easy} to others`;
export const givenWords = (count: number) => `${count} ${count === 1 ? "booking is" : "bookings are"} with somebody else now, same time`;

/** Who takes it over, or why nobody does in the one press. */
function Goes({ row, rows, nameOf }: { row: CoverRow; rows: readonly CoverRow[]; nameOf: (id: string) => string }) {
  if (row.gives) return <><ArrowRight aria-hidden className="size-3.5 shrink-0" /><span className="sr-only">goes to </span>{nameOf(row.gives)}</>;
  if (row.asked) return <><Heart aria-hidden className="size-3.5 shrink-0 fill-current" /><span>Asked for {nameOf(row.staffId)}, ask first</span></>;
  if (row.paying) return "Is paying online now";
  const friend = row.togetherId && rows.find((one) => one !== row && one.togetherId === row.togetherId && one.start === row.start && (one.asked || one.paying));
  return <span className={row.could.length ? undefined : TONES.warning.text}>{friend ? `Came with ${friend.guestName || "somebody"}, ask first` : row.could.length ? `${row.could.length} free, choose one` : "Nobody free then"}</span>;
}

/** One line for each, day by day, in time order. `open`: what a press on a line does, around what it says. */
export function CoverList({ cover: { rows, more }, nameOf, several, open }: { cover: Cover; nameOf: (id: string) => string; /** More than one person is off, so each line says who. */ several: boolean; open: (row: CoverRow, children: ReactNode, className: string) => ReactNode }) {
  const days = [...new Set(rows.map((row) => resortTodayIso(row.start)))];
  return (
    <div className="grid gap-2" data-testid="cover-list">
      {days.map((day) => (
        <div key={day}>
          {days.length > 1 ? <p className="pt-1 pb-0.5 text-xs font-medium text-muted-foreground">{formatDate(day, { style: "short", weekday: true })}</p> : null}
          <ul className="divide-y divide-border">
            {rows.filter((row) => resortTodayIso(row.start) === day).map((row) => (
              <li key={row.appointmentId} className="flex flex-wrap items-center gap-x-3">
                {open(row, <>
                  <span className="w-11 shrink-0 tabular-nums">{resortTime24(row.start)}</span>
                  <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3">
                    <span className="min-w-0 flex-1 basis-32">
                      <span className="block font-medium break-words">{row.guestName || "Unnamed guest"}</span>
                      <span className="block text-xs text-muted-foreground">{[row.service, `${row.minutes} min`, several && `with ${nameOf(row.staffId)}`].filter(Boolean).join(" · ")}</span>
                    </span>
                    <span className={cn("flex min-w-0 items-center gap-1.5", row.gives ? "font-medium" : "text-muted-foreground")}><Goes row={row} rows={rows} nameOf={nameOf} /></span>
                  </span>
                </>, "flex min-h-11 min-w-0 flex-1 items-center gap-x-3 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring")}
                {row.asked && row.phone ? <a href={`tel:${row.phone}`} className="inline-flex min-h-9 items-center rounded-sm px-2 text-sm tabular-nums underline decoration-muted-foreground/40 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">{row.phone}</a> : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {more ? <p className="text-xs text-muted-foreground">There are more. They follow once these are done.</p> : null}
    </div>
  );
}
