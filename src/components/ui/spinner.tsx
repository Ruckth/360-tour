import { Loader2 } from "lucide-react";
import type { ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";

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
      className={cn("size-4 text-muted-foreground motion-safe:animate-spin motion-reduce:animate-pulse", className)}
      {...props}
    />
  );
}
