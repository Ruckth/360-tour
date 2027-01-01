import type { Doc } from "convex/_generated/dataModel";
import { useEffect, useRef } from "react";
import { coverMain, CoverList, useCover, type CoverRow, type CoverScope } from "@/components/admin/cover/CoverList";
import { coverWords } from "@/components/admin/cover/use-needs-cover";
import { firstName } from "@/lib/admin/in-hand/calendar";
import { and } from "@/lib/admin/in-hand/hold";
import { formatDate } from "@/shared/format/dates";
import { useConnected } from "@/shared/convex/use-connected";
import { Frame, type Main } from "./Frame";

/** Who needs somebody else while their therapist is away: one press for all that can keep their time, then one after the other. */
export function CoverHand({ scope, today, staff, onRow, onGiven, onDone, onClose }: {
  scope: CoverScope;
  today: string;
  staff: readonly Doc<"staff">[];
  /** Goes on with this one in the bar. */
  onRow: (row: CoverRow) => void;
  onGiven: (given: { key: string; count: number }) => void;
  /** Nobody needs cover any more. */
  onDone: () => void;
  onClose: () => void;
}) {
  const cover = useCover(scope, onGiven), { rows, easy, loading, saving, error, more } = cover, connected = useConnected();
  const nameOf = (id: string) => staff.find((person) => person._id === id)?.name ?? "Somebody";
  const who = scope.staffIds ?? [...new Set(rows.map((row) => row.staffId))], oneDay = scope.from === scope.to;
  const ended = useRef(false), done = !loading && !rows.length;
  useEffect(() => {
    if (!done || ended.current) return;
    ended.current = true;
    onDone();
  }, [done, onDone]);
  const main: Main | null = saving ? { label: "Saving…", run: () => {}, off: true }
    : loading ? { label: "Looking who is free…", run: () => {}, off: true }
    : easy ? { label: coverMain(cover), detail: "Same time", run: () => void cover.run() }
    : rows.length ? { label: `Find a place for ${firstName(rows[0].guestName) || "the first"}`, run: () => onRow(rows[0]) } : null;
  return (
    <Frame
      label="Who needs cover" testid="cover-hand" list main={main} busy={saving} closeLabel="Close, they still need cover" onClose={onClose} choices={null}
      who={<>
        <p className="text-base leading-tight font-semibold">{who.length ? `${and(who.map(nameOf))} ${who.length > 1 ? "are" : "is"} off${!oneDay ? "" : scope.from === today ? " today" : ` ${formatDate(scope.from, { style: "short", weekday: true })}`}` : loading ? "Who needs cover" : "Nobody needs cover"}</p>
        <p role="status" className="text-xs text-muted-foreground">{loading ? "Looking who is free…" : coverWords(rows.length, more)}</p>
      </>}
      line={<>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : saving && !connected ? <p role="status" className="text-sm font-medium">No connection. They go to others as soon as you are back online.</p> : null}
        <CoverList cover={cover} nameOf={nameOf} several={who.length > 1} open={(row, children, className) => <button type="button" disabled={saving} className={className} onClick={() => onRow(row)}>{children}</button>} />
      </>}
    />
  );
}
