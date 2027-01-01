import type { MouseEvent, ReactNode } from "react";
import type { Href } from "@/platform/href";
import Link from "@/platform/link";
import { cn } from "@/lib/utils";

/**
 * The row's main action: a button (which may open the row's `detail`, or with `pressed` is an on/off
 * toggle that says its state) or a link.
 */
type RowAction =
  | { onClick: (event: MouseEvent<HTMLButtonElement>) => void; open?: boolean; disabled?: boolean; current?: boolean; pressed?: boolean; href?: never }
  // A link takes `onClick` to open in place (platform/link opensInPlace); it never preloads then.
  | { href: Href; onClick?: (event: MouseEvent<HTMLAnchorElement>) => void; current?: boolean; open?: never; disabled?: never; pressed?: never };

export type RowProps = RowAction & {
  /** `card`: a row that stands alone in a card (a div with the card's p-4 inset), not in a list. */
  variant?: "card";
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

/** Every band uses one inset, so header, controls and detail share their edges. */
const INSET = {
  row: { x: "px-3 sm:px-4", y: "py-2.5", end: "pb-2.5", trailing: "" },
  // A card's taller inset: with a subtitle the controls drop to the title's line, off the card's edge.
  card: { x: "px-4", y: "py-4", end: "pb-4", trailing: "group-has-[[data-slot=row-subtitle]:not(:empty)]/row-head:pt-2" },
};
const PRIMARY_FOCUS = "has-[[data-slot=row-action]:focus-visible]:outline-2 has-[[data-slot=row-action]:focus-visible]:-outline-offset-2 has-[[data-slot=row-action]:focus-visible]:outline-ring";
/** Each tone's surface at rest, while open (lit only while the pointer is on the main action, not inside its editor) and on hover. */
const SURFACE = {
  default: {
    rest: "",
    open: "bg-muted/50 ring-1 ring-inset ring-border/70 has-[[data-slot=row-action]:hover]:bg-muted/80",
    hover: "hover:bg-muted/60",
  },
  warning: {
    rest: "bg-amber-50/70 dark:bg-amber-400/5",
    open: "ring-1 ring-inset ring-amber-500/30 has-[[data-slot=row-action]:hover]:bg-amber-100/70 dark:has-[[data-slot=row-action]:hover]:bg-amber-400/10",
    hover: "hover:bg-amber-100/70 dark:hover:bg-amber-400/10",
  },
};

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
  const { variant, leading, title, subtitle, meta, trailing, body, controls, detail, tone } = props;
  const Root = variant === "card" ? "div" : "li";
  const inset = INSET[variant ?? "row"];
  const open = Boolean(props.open);
  const surface = SURFACE[tone ?? "default"];
  const content = (
    <>
      {leading ? <span className="shrink-0">{leading}</span> : null}
      {/* With enlarged text the title keeps a readable width and the meta wraps below it. */}
      <span className="min-w-24 flex-1">
        <span className="block font-medium [overflow-wrap:anywhere]">{title}</span>
        {subtitle ? <span data-slot="row-subtitle" className="block text-xs text-muted-foreground empty:hidden">{subtitle}</span> : null}
      </span>
      {meta ? <span className="ms-auto max-w-full shrink-0 text-end">{meta}</span> : null}
    </>
  );
  // A single line of text centres beside a photo; with a subtitle the text starts at the top.
  const action = cn(
    "flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-3 text-start outline-none after:absolute after:inset-0 has-[[data-slot=row-subtitle]:not(:empty)]:items-start disabled:cursor-default",
    inset.y,
  );
  return (
    <Root
      data-slot="row"
      data-open={open || undefined}
      className={cn(
        // Square in a divided list (a parent with the literal `divide-y` class), so the hairlines
        // between rows stay straight. An open row's ring replaces the hairlines on both its edges.
        "relative rounded-lg text-sm transition-colors motion-reduce:transition-none [.divide-y>&]:rounded-none data-open:border-b-transparent [&:has(+[data-open])]:border-b-transparent",
        PRIMARY_FOCUS,
        surface.rest,
        open ? surface.open : !props.disabled && surface.hover,
      )}
    >
      {/* With a subtitle, trailing controls line up with the title, as the meta does. */}
      <div className={cn("group/row-head flex items-center gap-2 has-[[data-slot=row-subtitle]:not(:empty)]:items-start", inset.x)}>
        {props.href !== undefined ? (
          <Link data-slot="row-action" href={props.href} onClick={props.onClick} preload={!props.onClick} aria-current={props.current ? "true" : undefined} className={action}>{content}</Link>
        ) : (
          <button
            type="button"
            data-slot="row-action"
            onClick={props.onClick}
            disabled={props.disabled}
            aria-expanded={props.open}
            aria-pressed={props.pressed}
            aria-current={props.current ? "true" : undefined}
            className={action}
          >
            {content}
          </button>
        )}
        {trailing ? <div className={cn("relative flex shrink-0 items-center gap-1 empty:hidden", inset.trailing)}>{trailing}</div> : null}
      </div>
      {body ? <div className={cn("grid gap-2", inset.x, inset.end)}>{body}</div> : null}
      {controls ? <div className={cn("relative grid gap-2 empty:hidden", inset.x, inset.end)}>{controls}</div> : null}
      {/* Padding, not margin: a tap in the gutter beside the editor lands on it, not on the main action. */}
      {open && detail ? (
        <div data-slot="row-detail" className={cn("relative", inset.x)}>
          <div className="border-t border-border/70">{detail}</div>
        </div>
      ) : null}
    </Root>
  );
}
