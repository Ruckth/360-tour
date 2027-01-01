import { useState, type ReactNode, type Ref } from "react";
import { Disclosure } from "@/components/ui/disclosure";
import { cn } from "@/lib/utils";

/**
 * One thing to set up, as a closed row saying where it stands. It opens by itself when it needs something, and never
 * closes by itself: someone may be reading or typing in it. What is inside stays mounted while closed.
 */
export function SetupRow({ title, state, need = false, unsaved = false, headingRef, headingId, className, children }: {
  title: string;
  state: ReactNode;
  need?: boolean;
  /** A change in it that is not saved yet is said on the closed row. */
  unsaved?: boolean;
  headingRef?: Ref<HTMLSpanElement>;
  headingId?: string;
  className?: string;
  children: ReactNode;
}) {
  const [row, setRow] = useState({ need, open: need });
  if (need !== row.need) setRow({ need, open: need || row.open });
  return (
    <Disclosure
      className={className}
      contentClassName="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3"
      open={row.open}
      onOpenChange={(open) => setRow((old) => ({ ...old, open }))}
      label={<span ref={headingRef} id={headingId} role="heading" aria-level={3} tabIndex={-1} className="font-semibold">{title}</span>}
      hint={<span data-need={need || undefined} className={cn(need && "font-medium text-foreground")}>{state}{unsaved ? <span className="text-destructive"> · not saved</span> : null}</span>}
    >
      {children}
    </Disclosure>
  );
}
