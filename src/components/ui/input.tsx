import { forwardRef, type HTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Fields whose calendar or clock icon the browser draws itself: dark mode has to ask for the light one. */
const PICKERS = new Set(["date", "time", "datetime-local", "month", "week"]);

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      className={cn(
        "flex h-10 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground max-md:text-base pointer-coarse:min-h-11 shadow-sm transition placeholder:font-sans placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        type && PICKERS.has(type) && "dark:[color-scheme:dark]",
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = "Input";

/**
 * One bordered field around a borderless input and what comes before it: a text `prefix` (a short
 * link's "go.resort/") or a control passed as a child (a contact-app picker). It has a minimum height,
 * never a fixed one, so it grows with 44px touch controls instead of clipping them. A long prefix ends
 * in an ellipsis inside its own span and leaves the input at least 45% of the width. The field owns
 * its layout, so it takes no className; `size="sm"` matches h-9 neighbours.
 */
export function InputGroup({
  prefix,
  invalid,
  size = "default",
  children,
  ...props
}: Omit<HTMLAttributes<HTMLDivElement>, "className" | "prefix"> & {
  prefix?: ReactNode;
  invalid?: boolean;
  size?: "sm" | "default";
  className?: never;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 items-stretch overflow-hidden rounded-lg border border-input bg-background shadow-sm transition focus-within:border-ring focus-within:ring-2 focus-within:ring-ring pointer-coarse:min-h-11",
        size === "sm" ? "min-h-9" : "min-h-10",
        // A direct input fills the field: the field's height and the width the prefix leaves.
        "[&>input]:h-auto [&>input]:min-h-0 [&>input]:py-0 [&>input]:min-w-0 [&>input]:flex-1 [&>input]:rounded-none [&>input]:border-0 [&>input]:bg-transparent [&>input]:shadow-none [&>input]:outline-none [&>input:focus-visible]:ring-0",
        invalid && "border-destructive",
      )}
      {...props}
    >
      {prefix ? (
        <span className="flex max-w-[55%] shrink-0 items-center border-r border-border bg-muted/60 px-3 text-sm text-muted-foreground">
          <span className="min-w-0 truncate">{prefix}</span>
        </span>
      ) : null}
      {children}
    </div>
  );
}
