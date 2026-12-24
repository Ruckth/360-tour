import { Check } from "lucide-react";
import type { HeardFrom } from "convex/shared/heardFrom";
import { cn } from "@/lib/utils";
import { HEARD_FROM_OPTIONS } from "./heard-from";

/**
 * "Heard from" as one row of chips: one tap picks an answer, tapping the picked one clears it.
 * Optional, so nothing is picked to begin with. Same look as the quick-reason chips.
 */
export function HeardFromChips({
  value,
  onChange,
  labelledBy,
  disabled = false,
  className,
}: {
  value: HeardFrom | null;
  onChange: (next: HeardFrom | null) => void;
  /** The id of the visible "Heard from" label. */
  labelledBy: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div role="group" aria-labelledby={labelledBy} className={cn("flex flex-wrap gap-1.5", className)} data-testid="heard-from-chips">
      {HEARD_FROM_OPTIONS.map(({ value: option, label }) => {
        const pressed = value === option;
        return (
          <button
            key={option}
            type="button"
            aria-pressed={pressed}
            disabled={disabled}
            onClick={() => onChange(pressed ? null : option)}
            className={cn(
              "inline-flex min-h-8 items-center gap-1 rounded-full border px-3 text-xs font-semibold whitespace-nowrap transition-colors duration-150 ease-out pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-45",
              pressed ? "border-foreground bg-foreground text-background shadow-sm" : "border-border bg-muted text-foreground hover:border-foreground/40",
            )}
          >
            {pressed ? <Check aria-hidden className="size-3.5 shrink-0" /> : null}
            {label}
          </button>
        );
      })}
    </div>
  );
}
