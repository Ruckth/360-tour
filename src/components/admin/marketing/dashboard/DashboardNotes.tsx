import { ChevronDown, Info, TriangleAlert } from "lucide-react";
import { Fragment, useId, useState, type ReactNode } from "react";
import { ExpandableContent } from "@/components/ui/expandable";
import { cn } from "@/lib/utils";

/** One note above the figures: its title is the folded line's preview when it comes first. */
export type DashboardNote = { key: string; title: string; warning?: boolean; node: ReactNode };

/**
 * Notes about the figures (incomplete read, other currencies, one property, setup to do). One note
 * shows as it is; two or more fold into one line, "3 notes · <the first one's title>", that opens in
 * place. Put the most important note first.
 */
export function DashboardNotes({ notes }: { notes: DashboardNote[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (notes.length === 0) return null;
  if (notes.length === 1) return <>{notes[0].node}</>;
  const warning = notes.some((note) => note.warning);
  const Icon = warning ? TriangleAlert : Info;
  return (
    <div className="grid min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          "flex min-h-10 w-full min-w-0 items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11",
          warning ? "border-amber-200 bg-amber-50 hover:bg-amber-100/70 dark:border-amber-400/30 dark:bg-amber-400/10 dark:hover:bg-amber-400/15" : "border-border bg-muted/50 hover:bg-muted",
        )}
      >
        <Icon aria-hidden className={cn("size-4 shrink-0", warning ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")} />
        <span className="shrink-0 font-medium text-foreground">{notes.length} notes</span>
        <span aria-hidden className="shrink-0 text-muted-foreground">·</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{notes[0].title}</span>
        <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} />
      </button>
      <ExpandableContent open={open} id={id}>
        <div className="grid gap-2 pt-2">
          {notes.map((note) => <Fragment key={note.key}>{note.node}</Fragment>)}
        </div>
      </ExpandableContent>
    </div>
  );
}
