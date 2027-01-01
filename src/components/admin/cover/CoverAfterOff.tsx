import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import { resortTodayIso } from "convex/shared/time";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { staffCalendarHref } from "@/lib/staff-links";
import Link from "@/platform/link";
import { errorText } from "@/shared/format/errors";
import { CoverList, coverMain, useCover, type CoverScope } from "./CoverList";
import { givenWords } from "./use-needs-cover";

/**
 * After time off was saved over bookings, in the same window: who needs somebody else, one button that gives away all that
 * can keep their time, and a way to each of the others on the calendar. Undo takes back the last step first, then the time off.
 */
export function CoverAfterOff({ scope, offKey, several, nameOf, onUndone, onClose }: { scope: CoverScope; offKey: string; several: boolean; nameOf: (id: string) => string; /** The time off is gone again. */ onUndone: () => void; onClose: () => void }) {
  const [given, setGiven] = useState<{ key: string; count: number } | null>(null), cover = useCover(scope, setGiven), { rows, easy, loading, saving } = cover;
  const undo = useMutation(api.services.commands.undoTogether.undoTogether), [undoing, setUndoing] = useState(false), [error, setError] = useState("");
  async function back() {
    setUndoing(true);
    setError("");
    try {
      await undo({ key: given?.key ?? offKey });
      if (given) setGiven(null);
      else onUndone();
    } catch (failure) {
      setError(errorText(failure, "Couldn’t undo. Try again."));
    } finally {
      setUndoing(false);
    }
  }
  const words = loading ? "" : rows.length ? `${rows.length} ${rows.length === 1 ? "booking needs" : "bookings need"} cover${given ? " still" : ""}:` : given ? "Everybody has somebody now." : "";
  return (
    <div className="grid min-w-0 gap-3">
      <div role="status" className="grid gap-1 text-sm">
        {given ? <p>{givenWords(given.count)}.</p> : null}
        {loading ? <Spinner label="Looking who can take over" /> : words ? <p className="font-medium">{words}</p> : null}
      </div>
      <CoverList cover={cover} nameOf={nameOf} several={several} open={(row, children, className) => (
        <Link className={className} onClick={(event) => { if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onClose(); }} href={staffCalendarHref({ date: resortTodayIso(row.start), cover: row.appointmentId })}>{children}</Link>
      )} />
      {cover.error || error ? <p role="alert" className="text-sm text-destructive">{cover.error || error}</p> : null}
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={saving || undoing} onClick={() => void back()}>{undoing ? <Spinner className="text-current" /> : null}Undo</Button>
        <Button type="button" variant={easy ? "ghost" : "default"} disabled={saving} onClick={onClose}>Done</Button>
        {easy ? <Button type="button" disabled={saving || undoing} onClick={() => void cover.run()}>{saving ? <Spinner className="text-current" /> : null}{coverMain(cover)}</Button> : null}
      </DialogFooter>
    </div>
  );
}
