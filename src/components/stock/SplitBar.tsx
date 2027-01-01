import { cn } from "@/lib/utils";

const TONES = {
  done: "bg-emerald-600 dark:bg-emerald-400",
  held: "bg-amber-500 dark:bg-amber-400",
  bad: "bg-red-600 dark:bg-red-400",
  rest: "bg-foreground/15",
  // Parts that are neither good nor bad: one colour in three strengths.
  first: "bg-primary",
  second: "bg-primary/60",
  third: "bg-primary/30",
} as const;

/** One quantity split into its parts, drawn to scale. The words beside it say the same, so a screen reader skips it. */
export function SplitBar({ parts, className }: { parts: readonly { units: number; tone: keyof typeof TONES }[]; className?: string }) {
  const shown = parts.filter((part) => part.units > 0);
  if (!shown.length) return null;
  return (
    <span aria-hidden data-slot="split-bar" className={cn("flex h-2 min-w-0 gap-px overflow-hidden rounded-full", className)}>
      {shown.map((part) => <span key={part.tone} data-tone={part.tone} className={cn("min-w-1.5", TONES[part.tone])} style={{ flex: `${part.units} 1 0%` }} />)}
    </span>
  );
}

/** The same colour as its part of the bar, before that part's words. */
export function SplitKey({ tone }: { tone: keyof typeof TONES }) {
  return <span aria-hidden className={cn("inline-block size-2.5 shrink-0 rounded-sm", TONES[tone])} />;
}
