import { publishChecklist } from "convex/shared/villaPublish";
import type { Doc } from "convex/_generated/dataModel";
import { Check, ChevronRight, CircleAlert, CircleDashed } from "lucide-react";
import Link from "@/platform/link";
import { adminPropertyTabPath, type AdminPropertyTab } from "./admin-routes";

const STATE = {
  done: { icon: Check, word: "Done", tone: "text-muted-foreground" },
  needed: { icon: CircleAlert, word: "Needed to publish", tone: "text-destructive" },
  advised: { icon: CircleDashed, word: "Recommended", tone: "text-amber-700 dark:text-amber-400" },
};

/** What to look at before a villa goes live; each row opens the tab that fixes it. */
export function PublishChecklist({ property, roomCount, onOpen }: { property: Doc<"properties">; roomCount: number; onOpen: (tab: AdminPropertyTab) => void }) {
  return (
    <section aria-labelledby="before-publishing" className="border border-border bg-card">
      <h3 id="before-publishing" className="border-b border-border px-4 py-2 text-sm font-semibold">Before publishing</h3>
      <ul className="divide-y divide-border">
        {publishChecklist(property, roomCount).map((row) => {
          const { icon: Icon, word, tone } = STATE[row.state];
          return (
            <li key={row.label}>
              <Link
                href={adminPropertyTabPath(property._id, row.tab)}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                  event.preventDefault();
                  onOpen(row.tab);
                }}
                className="flex min-h-11 items-center gap-2 px-4 py-2 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <Icon aria-hidden className={`size-4 shrink-0 ${tone}`} />
                <span className="min-w-0 flex-1">{row.label}</span>
                <span className={`text-xs ${tone}`}>{word}</span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
