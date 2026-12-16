// After Kokonut UI's Stack Panel, MIT (kokonutui.com): a Web Animations slide, no gesture library.
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";

export type StackRow = {
  id: string;
  label: string;
  /** Quiet text on the right: a setting's current value. */
  detail?: string;
  /** The page this row opens (a chevron row). */
  to?: string;
  /** A switch row in this state; `onSelect` flips it. */
  checked?: boolean;
  /** A pick-one row: a check when chosen. */
  selected?: boolean;
  onSelect?: () => void;
  tone?: "default" | "danger";
};

export type StackSection = { title?: string; rows: StackRow[]; footer?: string };
export type StackPage = { title: string; sections: StackSection[] };

export type StackPanelCopy = {
  /** Names the Back button, which shows the parent page's title. */
  back: (title: string) => string;
};

export const STACK_PANEL_COPY: StackPanelCopy = { back: (title) => `Back to ${title}` };

const SLIDE = { duration: 280, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };

/**
 * Settings that drill in, as on a phone (a partner's payout account, tax ID, language). A row with
 * `to` opens its page from the right and focus moves to that page's heading; Back (or Escape) slides
 * home and focus returns to the row that opened it. Rows also switch (`checked`) or pick one
 * (`selected`). Hairline rows with no card of their own; the slide is off with reduced motion.
 */
export function StackPanel({ pages, root, copy = STACK_PANEL_COPY, className }: {
  pages: Record<string, StackPage>;
  /** The page the panel starts on. */
  root: string;
  copy?: StackPanelCopy;
  className?: string;
}) {
  const [stack, setStack] = useState<string[]>([root]);
  // How the last move went, and the row that opened each page, for focus on the way back.
  const move = useRef<{ direction: 1 | -1; opener?: string } | null>(null);
  const openers = useRef<string[]>([]);
  const body = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const topId = stack.at(-1) ?? root;
  const page = pages[topId] ?? pages[root];
  const parent = stack.length > 1 ? pages[stack.at(-2) ?? root] : undefined;

  useLayoutEffect(() => {
    const last = move.current;
    if (!last) return;
    move.current = null;
    const el = body.current;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (el && !reduce && typeof el.animate === "function") {
      el.animate(
        last.direction === 1
          ? [{ transform: "translateX(100%)" }, { transform: "translateX(0)" }]
          : [{ transform: "translateX(-30%)", opacity: 0.4 }, { transform: "translateX(0)", opacity: 1 }],
        SLIDE,
      );
    }
    const row = last.opener ? el?.querySelector<HTMLElement>(`[data-row="${CSS.escape(last.opener)}"]`) : null;
    (row ?? heading.current)?.focus({ preventScroll: true });
  }, [stack]);

  const open = (row: StackRow) => {
    row.onSelect?.();
    if (!row.to || !pages[row.to]) return;
    openers.current.push(row.id);
    move.current = { direction: 1 };
    setStack((current) => [...current, row.to as string]);
  };
  const back = () => {
    if (stack.length < 2) return;
    move.current = { direction: -1, opener: openers.current.pop() };
    setStack((current) => current.slice(0, -1));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && stack.length > 1) {
      event.preventDefault();
      back();
    }
  };

  return (
    // Escape is a shortcut for the Back button, which is always there when it works.
    <div data-slot="stack-panel" className={cn("relative w-full overflow-hidden", className)} onKeyDown={onKeyDown}>
      <div className="relative flex min-h-11 items-center justify-center border-b border-border px-2">
        {parent ? (
          <button
            type="button"
            aria-label={copy.back(parent.title)}
            onClick={back}
            className="absolute left-0 flex max-w-[30%] items-center rounded-md py-1.5 pl-0.5 pr-2 text-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
          >
            <ChevronLeft aria-hidden className="size-4 shrink-0" />
            <span className="min-w-0 truncate">{parent.title}</span>
          </button>
        ) : null}
        <h2 ref={heading} tabIndex={-1} className="max-w-[55%] truncate text-[15px] font-semibold outline-none">{page?.title}</h2>
      </div>
      <div ref={body} key={`${topId}-${stack.length}`} className="grid gap-5 pb-3 pt-3">
        {page?.sections.map((section, index) => (
          <section key={section.title ?? index}>
            {section.title ? <h3 className="mb-1 px-2 text-xs font-medium text-muted-foreground">{section.title}</h3> : null}
            <ul className="m-0 list-none divide-y divide-border p-0">
              {section.rows.map((row) => <li key={row.id}><Row row={row} onOpen={open} /></li>)}
            </ul>
            {section.footer ? <p className="mt-1.5 px-2 text-xs text-muted-foreground">{section.footer}</p> : null}
          </section>
        ))}
      </div>
    </div>
  );
}

function Row({ row, onOpen }: { row: StackRow; onOpen: (row: StackRow) => void }) {
  const content = (
    <>
      <span className={cn("min-w-0 flex-1 truncate text-left text-[15px]", row.tone === "danger" && "text-destructive")}>{row.label}</span>
      {row.detail ? <span className="max-w-[45%] shrink-0 truncate text-sm text-muted-foreground">{row.detail}</span> : null}
      {row.checked === undefined ? null : (
        <span aria-hidden className={cn("relative h-6 w-10 shrink-0 rounded-full transition-colors", row.checked ? "bg-foreground" : "bg-muted-foreground/70")}>
          <span className={cn("absolute left-0.5 top-0.5 size-5 rounded-full bg-background shadow-sm transition-transform motion-reduce:transition-none", row.checked && "translate-x-4")} />
        </span>
      )}
      {row.selected === undefined ? null : <Check aria-hidden className={cn("size-4 shrink-0", !row.selected && "invisible")} />}
      {row.to ? <ChevronRight aria-hidden className="-mr-1 size-4 shrink-0 text-muted-foreground" /> : null}
    </>
  );
  const base = "flex min-h-11 w-full items-center gap-2 px-2 py-2";
  if (!row.to && !row.onSelect) return <div className={base}>{content}</div>;
  return (
    <button
      type="button"
      data-row={row.id}
      role={row.checked === undefined ? undefined : "switch"}
      aria-checked={row.checked}
      aria-pressed={row.checked === undefined ? row.selected : undefined}
      onClick={() => onOpen(row)}
      className={cn(base, "outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring")}
    >
      {content}
    </button>
  );
}
