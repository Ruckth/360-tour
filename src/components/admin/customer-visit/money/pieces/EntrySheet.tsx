import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { entryCells, entryStatus, entryTitle, entryWhen, type About, type Entry } from "../join";
import { EntryActions, EntryItems, type DetailsProps } from "./EntryDetails";
import { StatusBadge } from "./MoneyRows";

/** A row with no paper to show: what is in it and what can be done with it. */
export default function EntrySheet({ entry, about, onClose, ...props }: DetailsProps & { entry: Entry; about: ReadonlyMap<string, About>; onClose: () => void }) {
  const cells = entryCells(entry);
  return (
    <Sheet open onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent className="w-full max-w-full sm:w-[min(36rem,calc(100vw-2rem))] sm:max-w-none" header={(
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <SheetTitle className="min-w-0 [overflow-wrap:anywhere]">{entryTitle(entry, about)}</SheetTitle>
            <StatusBadge status={entryStatus(entry)} />
          </div>
          <SheetDescription>{[entryWhen(entry), cells.amount, cells.paid].filter(Boolean).join(", ")}</SheetDescription>
        </>
      )}>
        <div className="grid gap-4">
          <EntryActions entry={entry} {...props} />
          <EntryItems entry={entry} {...props} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
