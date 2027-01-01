import { ArrowDown, ArrowLeftRight, ArrowRight } from "lucide-react";
import { useId } from "react";
import { MERGE_MOVES, type MergeMove } from "convex/shared/customerMerge";
import { CONTACT_NOT_SHOWN } from "convex/shared/customerPermissions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { CustomerDetail } from "./types";

const MOVES: Record<MergeMove, string> = {
  orders: "Orders", stays: "Stays", followUps: "Follow-ups", consent: "Marketing consent", credit: "Credit", memberships: "Memberships", tags: "Tags",
};

/** What the viewer already sees of this person on their profile: the server sends no more, and says when it holds something back. */
function Person({ person, kept }: { person: CustomerDetail; kept: boolean }) {
  const notes = person.notes || ("contact" in person ? "" : "No notes");
  return (
    <section aria-label={kept ? "Kept" : "Archived"} className={cn("grid min-w-0 content-start gap-1 rounded-lg border p-3 [overflow-wrap:anywhere]", kept ? "border-foreground bg-card" : "border-dashed border-foreground/50")}>
      <p className={cn("text-xs font-semibold", kept ? "text-foreground" : "text-muted-foreground")}>{kept ? "Keep" : "Archive as duplicate"}</p>
      <p className={cn("text-base font-semibold", !kept && "text-muted-foreground")}>{person.name}</p>
      {"contact" in person ? <p className="text-muted-foreground">{CONTACT_NOT_SHOWN}</p> : <>
        <p className="tabular-nums">{person.phone || "No phone"}</p>
        <p>{person.email || "No email"}</p>
      </>}
      {notes ? <p {...(notes.length > 160 ? { tabIndex: 0, role: "region", "aria-label": kept ? "Notes of the kept profile" : "Notes of the archived profile" } : {})}
        className="max-h-40 overflow-y-auto whitespace-pre-wrap text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">{notes}</p> : null}
    </section>
  );
}

/**
 * Two profiles before they are merged: the one that will be archived, what goes over, and the one that is
 * kept, each with its own contact and notes, which stay. What goes over is the merge's own list
 * (`MERGE_MOVES`). Side by side where there is room, one above the other with very large text.
 */
export function MergePicture({ archived, kept, onSwap, disabled }: { archived: CustomerDetail; kept: CustomerDetail; /** Missing where the archived one can't be the one to keep. */ onSwap?: () => void; disabled: boolean }) {
  const moves = useId();
  return (
    <div className="@container grid gap-2 text-sm">
      <div className="grid gap-2 @[19rem]:grid-cols-2">
        <Person person={archived} kept={false} />
        <div className="flex min-w-0 items-center gap-2 @[19rem]:order-last @[19rem]:col-span-2">
          <ArrowDown aria-hidden className="size-5 shrink-0 @[19rem]:hidden" />
          <p id={moves} className="shrink-0 text-muted-foreground">Moves</p>
          <ul aria-labelledby={moves} className="flex min-w-0 flex-1 flex-wrap gap-x-3 font-semibold">
            {MERGE_MOVES.map((kind) => <li key={kind}>{MOVES[kind]}</li>)}
          </ul>
          <ArrowRight aria-hidden className="size-5 shrink-0 @max-[19rem]:hidden" />
        </div>
        <Person person={kept} kept />
      </div>
      <p>Points and tier go over too. Each keeps its own contact details, notes and history. Both identities remain; issued receipts stay unchanged. The guest may have to sign in again.</p>
      {onSwap ? <Button type="button" variant="ghost" className="-ml-4 h-auto min-h-11 justify-self-start whitespace-normal text-left" disabled={disabled} onClick={onSwap}><ArrowLeftRight aria-hidden className="size-4" /> Keep the other profile instead</Button> : null}
    </div>
  );
}
