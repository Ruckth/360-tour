import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { TONES, type Tone } from "./status-tones";

/**
 * Status pill: tinted background, dot and a text label, so status never relies on colour alone.
 * Use with `statusMeta`: `<StatusBadge {...statusMeta("payment", booking.paymentStatus)} />`.
 */
export function StatusBadge({
  tone,
  label,
  plain = false,
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone: Tone; label: string; /** The words in their colour, without the pill; grey ones without the dot too. */ plain?: boolean }) {
  const classes = TONES[tone];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium",
        classes.text,
        !plain && ["rounded-full border px-2 py-0.5", classes.bg, classes.border],
        className,
      )}
      {...props}
    >
      {plain && tone === "muted" ? null : <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", classes.dot)} />}
      {label}
    </span>
  );
}
