/**
 * How the customer's visit looks: one filled button in sight, the rest flat, and a box only round what stands
 * apart (the open step) or warns. Import only text here: the page loads this before its parts.
 */

/** A part of the page: its title under one thin line, without a box. */
export const PART = "grid min-w-0 content-start gap-3 border-t border-border pt-4";

/** One of a few answers, with `variant="ghost"` and `aria-pressed`: a soft chip; the chosen one has a strong edge. */
export const PICK = "bg-muted hover:bg-muted/70 aria-pressed:border-foreground aria-pressed:bg-background aria-pressed:shadow-[inset_0_0_0_1px_var(--color-foreground)]";
