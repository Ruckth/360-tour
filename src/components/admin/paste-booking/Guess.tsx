import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A field filled from pasted text by a guess says so until somebody looks at it: a tap, a click or the keyboard's focus
 * on it is enough. Once looked at it is a field like the others.
 */
export function Guess({ on, onLook, className, children }: { on: boolean; onLook: () => void; className?: string; children: ReactNode }) {
  return (
    <div className={cn("grid min-w-0 content-start gap-1.5", on && "[&_button]:border-amber-500 [&_input]:border-amber-500", className)} data-guess={on || undefined}
      onFocusCapture={on ? onLook : undefined} onClickCapture={on ? onLook : undefined}>
      {children}
      {on ? <p className="text-xs font-medium text-amber-800 dark:text-amber-300">A guess from the text. Check it.</p> : null}
    </div>
  );
}
