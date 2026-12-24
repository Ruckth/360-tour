import type { TagColor } from "convex/shared/customerTags";
import { X } from "lucide-react";
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/**
 * The 8 tag colours (convex/shared/customerTags) as Tailwind palette tokens, the ones app.css's
 * calendar colours use: a 100 tint with 900 text in light (≥ 7:1), a 10% 400 wash with 200 text in
 * dark (≥ 7:1 on the card), and a solid 600 swatch for pickers (≥ 3:1 on the light card).
 */
export const TAG_TONES: Record<TagColor, { chip: string; swatch: string; label: string }> = {
  grey: { chip: "bg-slate-100 text-slate-900 dark:bg-slate-400/15 dark:text-slate-200", swatch: "bg-slate-600", label: "Grey" },
  rose: { chip: "bg-rose-100 text-rose-900 dark:bg-rose-400/15 dark:text-rose-200", swatch: "bg-rose-600", label: "Rose" },
  orange: { chip: "bg-orange-100 text-orange-900 dark:bg-orange-400/15 dark:text-orange-200", swatch: "bg-orange-600", label: "Orange" },
  amber: { chip: "bg-amber-100 text-amber-900 dark:bg-amber-400/15 dark:text-amber-200", swatch: "bg-amber-600", label: "Amber" },
  green: { chip: "bg-emerald-100 text-emerald-900 dark:bg-emerald-400/15 dark:text-emerald-200", swatch: "bg-emerald-600", label: "Green" },
  teal: { chip: "bg-teal-100 text-teal-900 dark:bg-teal-400/15 dark:text-teal-200", swatch: "bg-teal-600", label: "Teal" },
  blue: { chip: "bg-sky-100 text-sky-900 dark:bg-sky-400/15 dark:text-sky-200", swatch: "bg-sky-600", label: "Blue" },
  violet: { chip: "bg-violet-100 text-violet-900 dark:bg-violet-400/15 dark:text-violet-200", swatch: "bg-violet-600", label: "Violet" },
};

/** A colour's round swatch (the picker's options, the Manage tags colour choice). */
export function TagSwatch({ color, className }: { color: TagColor; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2.5 shrink-0 rounded-full", TAG_TONES[color].swatch, className)} />;
}

/**
 * A customer tag as a small pill. `onRemove` adds an × that names the tag for screen readers.
 * `archived`: a retired tag still on this customer, shown muted and labelled so.
 */
export function TagChip({ name, color, archived = false, onRemove, removeDisabled, className, ...props }: HTMLAttributes<HTMLSpanElement> & {
  name: string;
  color: TagColor;
  archived?: boolean;
  onRemove?: () => void;
  removeDisabled?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold",
        archived ? "border border-dashed border-border bg-transparent text-muted-foreground" : TAG_TONES[color].chip,
        className,
      )}
      title={archived ? `${name} (archived tag)` : undefined}
      {...props}
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
      {archived ? <span className="sr-only"> (archived)</span> : null}
      {onRemove ? (
        <button
          type="button"
          aria-label={`Remove tag ${name}`}
          disabled={removeDisabled}
          onClick={onRemove}
          className="relative -mr-0.5 rounded-full p-0.5 opacity-70 after:absolute after:-inset-1.5 after:content-[''] hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none pointer-coarse:after:-inset-3"
        >
          <X aria-hidden className="size-3" />
        </button>
      ) : null}
    </span>
  );
}

/** A row's first tags and "+N" for the rest (named in its tooltip and for screen readers). */
export function TagList({ tags, max, className }: { tags: readonly { _id: string; name: string; color: TagColor }[]; max: number; className?: string }) {
  if (!tags.length) return null;
  const rest = tags.slice(max);
  return (
    <ul aria-label="Tags" className={cn("flex flex-wrap items-center gap-1", className)}>
      {tags.slice(0, max).map((tag) => <li key={tag._id} className="min-w-0"><TagChip name={tag.name} color={tag.color} /></li>)}
      {rest.length ? (
        <li className="text-xs font-semibold text-muted-foreground" title={rest.map((tag) => tag.name).join(", ")}>
          +{rest.length}<span className="sr-only"> more: {rest.map((tag) => tag.name).join(", ")}</span>
        </li>
      ) : null}
    </ul>
  );
}
