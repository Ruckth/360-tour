import { Ban, Check, Clock, Globe, Hourglass, Lock } from "lucide-react";
import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { SITE_STRIPES } from "./site-stripes";

/** What the shapes mean, under the calendar and in the bar of a stay in the hand. */
export function VillaNightsKey({ cancelled }: { cancelled: boolean }) {
  const mark = "grid h-5 w-6 shrink-0 place-items-center";
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
      {([
        [Check, "bg-emerald-500/15 rounded-sm", "Paid"], [Clock, "bg-blue-500/15 rounded-sm", "Booked, money due"], [Hourglass, "rounded-sm outline outline-1 -outline-offset-1 outline-dashed outline-amber-500", "Held, not confirmed"],
        [Globe, `rounded-sm ${SITE_STRIPES}`, "Another site"], [Lock, "bg-muted", "Blocked"], ...(cancelled ? [[Ban, "", "Cancelled"]] as const : []),
      ] as const).map(([Icon, look, word]) => (
        <li key={word} className="flex items-center gap-1.5"><span aria-hidden className={cn(mark, look)} style={{ "--ec-event-color": "var(--color-violet-500)" } as CSSProperties}><Icon className="size-3 text-foreground" /></span>{word}</li>
      ))}
    </ul>
  );
}
