import type { MouseEvent, ReactNode } from "react";
import type { Href } from "@/platform/href";
import Link from "@/platform/link";
import { cn } from "@/lib/utils";

/** The row's main action: a button (which may open the row's `detail`) or a link. */
type RowAction =
  | { onClick: (event: MouseEvent<HTMLButtonElement>) => void; open?: boolean; disabled?: boolean; current?: boolean; href?: never }
  | { href: Href; onClick?: never; open?: never; disabled?: never; current?: never };

export type RowProps = RowAction & {
  /** `div` for a row that stands alone (a card), not in a list. */
  as?: "li" | "div";
  /** A photo or icon before the title. */
  leading?: ReactNode;
  title: ReactNode;
  /** Lines under the title. Nothing renders when it renders nothing, so no empty band. */
  subtitle?: ReactNode;
  /** A price, time or chevron at the end of the main action. */
  meta?: ReactNode;
  /** Controls beside the main action on its line (⋯, Restore…). */
  trailing?: ReactNode;
  /** Full-width content under the header that still opens the row (a stats strip). */
  body?: ReactNode;
  /** Full-width controls and notices under the header (a stepper, View customer, Take payment). */
  controls?: ReactNode;
  /** The editor shown while `open`, under a hairline. */
  detail?: ReactNode;
  tone?: "warning";
  /** The row owns its surface and inset: callers can't restyle it. */
  className?: never;
};

/** Every band uses this one inset, so header, controls and detail share their edges. */
const INSET = "px-3 sm:px-4";
const PRIMARY_FOCUS = "has-[[data-slot=row-action]:focus-visible]:outline-2 has-[[data-slot=row-action]:focus-visible]:-outline-offset-2 has-[[data-slot=row-action]:focus-visible]:outline-ring";

/**
 * A list row that can hold controls and open into an editor (plan L7). One surface, the row itself,
 * takes the hover, keyboard-focus and open highlight, so the main action, the controls and the
 * opened detail always light together, on one inset.
 *
 * The main action is a real button or link around the leading, title, subtitle and meta. Its
 * stretched ::after makes the whole row its hit area (44px tall at least); `trailing`, `controls`
 * and `detail` sit above it as siblings, never inside it, so they stay their own targets.
 */
export function Row(props: RowProps) {
  const { as: Root = "li", leading, title, subtitle, meta, trailing, body, controls, detail, tone } = props;
  const open = Boolean(props.open);
  const content = (
    <>
      {leading ? <span className="shrink-0">{leading}</span> : null}
      {/* With enlarged text the title keeps a readable width and the meta wraps below it. */}
      <span className="min-w-24 flex-1">
        <span className="block font-medium [overflow-wrap:anywhere]">{title}</span>
        {subtitle ? <span data-slot="row-subtitle" className="block text-xs text-muted-foreground empty:hidden">{subtitle}</span> : null}
      </span>
      {meta ? <span className="ms-auto shrink-0 text-end">{meta}</span> : null}
    </>
  );
  // A single line of text centres beside a photo; with a subtitle the text starts at the top.
  const action = "flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-3 py-2.5 text-start outline-none after:absolute after:inset-0 has-[[data-slot=row-subtitle]:not(:empty)]:items-start disabled:cursor-default";
  return (
    <Root
      data-slot="row"
      data-open={open || undefined}
      className={cn(
        "relative rounded-lg text-sm transition-colors motion-reduce:transition-none",
        PRIMARY_FOCUS,
        tone === "warning"
          ? cn("bg-amber-50/70 dark:bg-amber-400/5", !props.disabled && "hover:bg-amber-100/70 dark:hover:bg-amber-400/10", open && "ring-1 ring-inset ring-amber-500/30")
          : open
            ? "bg-muted/50 ring-1 ring-inset ring-border/70 hover:bg-muted/80"
            : !props.disabled && "hover:bg-muted/60",
      )}
    >
      <div className={cn("flex items-center gap-2", INSET)}>
        {props.href !== undefined ? (
          <Link data-slot="row-action" href={props.href} className={action}>{content}</Link>
        ) : (
          <button
            type="button"
            data-slot="row-action"
            onClick={props.onClick}
            disabled={props.disabled}
            aria-expanded={props.open}
            aria-current={props.current ? "true" : undefined}
            className={action}
          >
            {content}
          </button>
        )}
        {trailing ? <div className="relative flex shrink-0 items-center gap-1">{trailing}</div> : null}
      </div>
      {body ? <div className={cn("grid gap-2 pb-2.5", INSET)}>{body}</div> : null}
      {controls ? <div className={cn("relative grid gap-2 pb-2.5 empty:hidden", INSET)}>{controls}</div> : null}
      {open && detail ? <div className="relative mx-3 border-t border-border/70 sm:mx-4">{detail}</div> : null}
    </Root>
  );
}
