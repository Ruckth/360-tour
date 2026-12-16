import * as ToggleGroupPrimitive from "@radix-ui/react-toggle-group";
import { createContext, useContext, useMemo, type ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";

/**
 * How the options share the group:
 * - `equal` (the segmented default): equal widths across the row.
 * - `fit`: each option as wide as its label, kept on one line; the group wraps rather than squeezing a label.
 * - `grid`: for long sets (payment methods). Two columns while the group's own container is under
 *   24rem, one row above it. The group owns that layout, so it takes no className.
 */
type Sizing = "equal" | "fit" | "grid";
type Variant = "default" | "segmented";
/** What each option needs from its group: plain classes it can emit, so a caller's own class wins in cn(). */
const GroupContext = createContext<{ variant?: Variant; sizing?: Sizing }>({});

type ToggleGroupProps<T extends string> = Omit<ToggleGroupPrimitive.ToggleGroupSingleProps, "type" | "value" | "onValueChange" | "className"> & {
  variant?: Variant;
  tone?: "strong" | "subtle";
  value: T;
  onValueChange: (value: T) => void;
} & ({ sizing?: "equal" | "fit"; className?: string } | { sizing: "grid"; className?: never });

/**
 * Single-select segmented control. One option always stays selected. The group has no fixed height:
 * it grows with its options, which are 44px tall on touch screens.
 */
export function ToggleGroup<T extends string>({
  className,
  value,
  onValueChange,
  variant = "default",
  tone = "strong",
  sizing = variant === "segmented" ? "equal" : undefined,
  ...props
}: ToggleGroupProps<T>) {
  const group = useMemo(() => ({ variant, sizing }), [variant, sizing]);
  const root = (
    <ToggleGroupPrimitive.Root
      type="single"
      value={value}
      onValueChange={(next) => {
        if (next) onValueChange(next as T);
      }}
      data-variant={variant}
      data-tone={tone}
      className={cn(
        "group/toggle flex rounded-lg border border-border bg-background p-1",
        variant === "segmented" && "rounded-full border-0 bg-muted p-0.5",
        // Wrapped onto more lines, a pill would turn into an oval: a rounded box (still a pill on one line).
        sizing === "fit" && "w-fit max-w-full flex-wrap",
        sizing === "fit" && variant === "segmented" && "rounded-3xl",
        sizing === "grid" && "grid grid-cols-2 @min-[24rem]:flex",
        sizing === "grid" && variant === "segmented" && "rounded-2xl @min-[24rem]:rounded-full",
        className,
      )}
      {...props}
    />
  );
  return (
    <GroupContext.Provider value={group}>
      {/* A container query reads an ancestor, so the grid group measures this wrapper. */}
      {sizing === "grid" ? <div className="@container min-w-0">{root}</div> : root}
    </GroupContext.Provider>
  );
}

export function ToggleGroupItem({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof ToggleGroupPrimitive.Item>) {
  const { variant, sizing } = useContext(GroupContext);
  return (
    <ToggleGroupPrimitive.Item
      className={cn(
        "inline-flex items-center justify-center gap-1 rounded-md px-3 py-2 text-xs font-semibold pointer-coarse:min-h-11 pointer-coarse:min-w-11 text-muted-foreground transition data-[state=off]:hover:bg-muted data-[state=off]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=on]:bg-primary data-[state=on]:text-primary-foreground data-[state=on]:shadow-sm",
        "group-data-[variant=segmented]/toggle:rounded-full group-data-[variant=segmented]/toggle:text-sm group-data-[tone=strong]/toggle:group-data-[variant=segmented]/toggle:data-[state=on]:bg-foreground group-data-[tone=strong]/toggle:group-data-[variant=segmented]/toggle:data-[state=on]:text-background",
        "group-data-[tone=subtle]/toggle:data-[state=on]:bg-background group-data-[tone=subtle]/toggle:data-[state=on]:text-foreground",
        // A minimum, never a fixed height, and a plain class: a caller's min-h-* replaces it, and
        // pointer-coarse:min-h-11 above still makes it 44px on touch. A caller wanting more than 44px
        // on touch also passes pointer-coarse:min-h-N.
        variant === "segmented" && "min-h-9",
        sizing === "equal" && "group-data-[variant=segmented]/toggle:flex-1",
        sizing === "fit" && "whitespace-nowrap",
        // An odd last option takes the whole bottom row of the two-column grid.
        sizing === "grid" && "flex-auto whitespace-nowrap last:odd:col-span-2",
        className,
      )}
      {...props}
    />
  );
}
