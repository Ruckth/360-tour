import { Loader2 } from "lucide-react";
import type { ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";

/** Loading indicator that screen readers announce. Pass `label` to say what is loading. */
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
      className={cn("size-4 animate-spin text-muted-foreground", className)}
      {...props}
    />
  );
}
