import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type Heading =
  | {
      title: ReactNode;
      /** `wrap` (default) lets a long name take two lines; `truncate` keeps one line with an ellipsis. */
      titleWrap?: "wrap" | "truncate";
      /** A status badge after the title. It never shrinks and is never cut off. */
      badge?: ReactNode;
      /** Lines under the title: a path, a hint, an unsaved-changes note. */
      description?: ReactNode;
      leading?: never;
    }
  | {
      /** A toolbar's own controls in place of a title (date navigation). */
      leading: ReactNode;
      title?: never;
      titleWrap?: never;
      badge?: never;
      description?: never;
    };

export type PaneHeaderProps = Heading & {
  /** `page` for a page or editor header, `section` (default) for a card section. */
  level?: "page" | "section";
  /** Buttons at the end. They wrap under the title as one group when the row runs out of space. */
  actions?: ReactNode;
  /** The header owns its wrapping and spacing: callers can't restyle it. */
  className?: never;
};

/**
 * One header for pages, panes and card sections (plan L8). The title sits in its own span, so
 * `truncate` never lands on a flex box and the badge stays visible. The title keeps at least 12rem:
 * when the actions don't fit beside that, they drop under it together instead of crushing it.
 */
export function PaneHeader(props: PaneHeaderProps) {
  const { level = "section", actions } = props;
  const truncate = props.titleWrap === "truncate";
  return (
    <div data-slot="pane-header" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      {props.leading !== undefined ? (
        <div className="flex min-w-0 flex-auto flex-wrap items-center gap-2">{props.leading}</div>
      ) : (
        <div className="min-w-0 flex-1 basis-48">
          <h2 className={cn("flex min-w-0 items-center font-semibold text-foreground", truncate ? "gap-2" : "flex-wrap gap-x-2 gap-y-1", level === "page" ? "text-lg" : "text-base")}>
            <span className={cn("min-w-0", truncate ? "truncate" : "[overflow-wrap:anywhere]")}>{props.title}</span>
            {props.badge ? <span className="flex shrink-0">{props.badge}</span> : null}
          </h2>
          {props.description ? <div className="mt-0.5 text-xs text-muted-foreground">{props.description}</div> : null}
        </div>
      )}
      {actions ? (
        <div data-slot="pane-header-actions" className="flex max-w-full flex-wrap items-center gap-2 empty:hidden pointer-coarse:[&_a]:min-h-11 pointer-coarse:[&_button]:min-h-11">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
