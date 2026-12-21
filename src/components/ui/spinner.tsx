import { Loader2 } from "lucide-react";
import type { ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";

/**
 * The motion every spinning element uses: it turns only when the person allows motion, and with reduced motion it fades
 * instead, so activity still shows without rotation. Use it (or Spinner) instead of animate-spin.
 */
export const SPIN_CLASSES = "motion-safe:animate-spin motion-reduce:animate-pulse";

/**
 * Loading indicator that screen readers announce. Pass `label` to say what is loading. With reduced motion it fades
 * instead of turning, so activity still shows without rotation.
 */
export function Spinner({
  className,
  label = "Loading",
  ...props
}: Omit<ComponentPropsWithoutRef<typeof Loader2>, "role" | "aria-label"> & { label?: string }) {
  const decorative = props["aria-hidden"] === true || props["aria-hidden"] === "true";
  return (
    <Loader2
      role={decorative ? undefined : "status"}
      aria-label={decorative ? undefined : label}
      className={cn("size-4 text-muted-foreground", SPIN_CLASSES, className)}
      {...props}
    />
  );
}
