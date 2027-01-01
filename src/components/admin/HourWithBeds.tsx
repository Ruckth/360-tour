import { BedDouble } from "lucide-react";
import { bedsWithin, type BedStep } from "convex/shared/beds";
import { resortTime24 } from "convex/shared/time";
import { cn } from "@/lib/utils";

/** An hour on the staff calendar with the most beds in use within it, once Settings has their number. Amber only when more are used than there are. */
export function HourWithBeds({ hour, beds: { have, inUse } }: { hour: number; beds: { have: number; inUse: readonly BedStep[] } }) {
  const count = bedsWithin(inUse, hour, hour + 3_600_000), words = `${count} of ${have} ${have === 1 ? "bed" : "beds"} in use`;
  return (
    <>
      <span className="block text-end">{resortTime24(hour)}</span>
      {count ? (
        <span data-beds={`${count}/${have}`} title={words} className={cn("mt-0.5 flex items-center justify-end gap-1 text-xs tabular-nums", count > have && "font-semibold text-amber-800 dark:text-amber-300")}>
          <BedDouble aria-hidden className="size-3 shrink-0 max-sm:hidden" />
          <span aria-hidden>{count}/{have}</span>
          <span className="sr-only">{words}</span>
        </span>
      ) : null}
    </>
  );
}
