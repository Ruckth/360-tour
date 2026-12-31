import { ChevronRight } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { Href } from "@/platform/href";
import Link from "@/platform/link";
import { opensInPlace } from "@/platform/opens-in-place";
import { cn } from "@/lib/utils";

export type SegmentedTab<T extends string> = { value: T; label: ReactNode };

/** Ids that tie a tab to the panel it shows: spread `tabPanelProps(id, value)` on the panel. */
export function tabPanelProps(id: string, value: string) {
  return {
    role: "tabpanel",
    id: `${id}-panel-${value}`,
    "aria-labelledby": `${id}-tab-${value}`,
  } as const;
}

type Shared<T extends string> = {
  value: T | null;
  /** Accessible name of the tab list or nav. */
  label: string;
  className?: string;
  /**
   * `line` (default): underlined tabs on a baseline, for a page's sections. `pill`: small rounded tabs on a muted
   * track, for views inside a section, so the two levels don't read as one strip.
   */
  variant?: "line" | "pill";
};

type TabListProps<T extends string> = Shared<T> & {
  as?: "tablist";
  /** A tab with `href` is a real link to the same place (a new tab works); a plain press still calls `onValueChange`. */
  tabs: readonly (SegmentedTab<T> & { href?: Href })[];
  onValueChange: (value: T) => void;
  id?: string;
  /** Id of one shared panel (e.g. a filtered list), when the tabs filter instead of switching panels. */
  controls?: string;
  activation?: "manual" | "automatic";
  /** Allow Up and Down to navigate this strip in addition to Left and Right. */
  verticalArrowKeys?: boolean;
  /** Stretch the tabs to fill the row. */
  fill?: boolean;
};

/** Section pages as a nav of real links (open in a new tab works); the current one has aria-current="page". */
type NavProps<T extends string> = Shared<T> & {
  as: "nav";
  tabs: readonly (SegmentedTab<T> & { href: Href })[];
};

/**
 * Scrolls `list` so `item` sits clear of the edge fades. Moves only the strip: scrollIntoView also
 * moves the page when a below-fold tab list (such as the dashboard breakdown) mounts.
 */
function reveal(list: Element, item: Element) {
  const row = list.getBoundingClientRect();
  const tab = item.getBoundingClientRect();
  if (tab.left < row.left + 16) list.scrollBy(tab.left - row.left - 16, 0);
  // Leave room for the overflow fade so the label stays fully readable.
  else if (tab.right > row.right - 32) list.scrollBy(tab.right - row.right + 32, 0);
}

/** Brings the selected tab into view, and tells where that left the strip. */
function revealSelected(list: Element) {
  const selected = list.querySelector('[aria-selected="true"], [aria-current="page"]');
  if (selected) reveal(list, selected);
  return list.scrollLeft;
}

/**
 * Visible focus (keyboard, or a script's focus() in Chromium) reveals its tab too: the browser scrolls
 * it only barely into view, under the fade. A pointer press doesn't, so the strip never moves
 * between press and release.
 */
function revealFocused(event: FocusEvent<HTMLElement>) {
  if (event.target.matches(":focus-visible")) reveal(event.currentTarget, event.target);
}

/**
 * Horizontally scrollable tabs: a tablist of buttons, or with `as="nav"` a nav of section links.
 * When they don't fit, an edge fade and a › button ("More tabs", or "More pages" in nav mode) show,
 * and the selected tab scrolls into view. Route-backed tabs may require explicit activation before
 * leaving a draft.
 */
export function SegmentedTabs<T extends string>(props: TabListProps<T> | NavProps<T>) {
  const { tabs, value, label, className } = props;
  const fill = props.as !== "nav" && props.fill === true;
  const pill = props.variant === "pill";
  // A state ref, so the effects run with whichever element mounts: a div (tablist) or a ul (nav).
  const [list, setList] = useState<HTMLElement | null>(null);
  const [overflow, setOverflow] = useState(false);
  const [scrollable, setScrollable] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  /** Where showing the selected tab left the strip. When it stands elsewhere, somebody moved it. */
  const placed = useRef(0);
  useEffect(() => {
    if (!list) return;
    const update = () => {
      // Reserve a separate button column instead of painting over a clipped tab label.
      setScrollable(list.scrollWidth > (list.parentElement?.clientWidth ?? list.clientWidth) + 2);
      setOverflow(list.scrollWidth - list.clientWidth - list.scrollLeft > 2);
      setScrolled(list.scrollLeft > 2);
    };
    const observer = new ResizeObserver((entries) => {
      update();
      // A label got wider after the strip was placed, as when the web font or a count arrives late: the
      // selected tab moved with it. A strip somebody scrolled since stays where they left it.
      if (list.scrollLeft === placed.current && entries.some(({ target }) => target !== list)) placed.current = revealSelected(list);
    });
    for (const box of [list, ...list.children]) observer.observe(box);
    list.addEventListener("scroll", update);
    update();
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", update);
    };
  }, [list, tabs.length]);
  useEffect(() => {
    if (list) placed.current = revealSelected(list);
  }, [list, value, scrollable]);

  // The baseline is an inset shadow, not a border, so the selected tab's underline sits on it
  // without overflowing the scroll box (which would clip the tab's touch area).
  const listClass = cn(
    "flex min-w-0 max-w-full overflow-x-auto",
    pill ? "flex-initial gap-0.5 rounded-full bg-muted p-0.5" : "flex-1 shadow-[inset_0_-1px_0_var(--color-border)]",
    fill ? "w-full" : !pill && "gap-6",
    scrolled && overflow
      ? "[mask-image:linear-gradient(to_right,transparent,#000_1rem,#000_calc(100%_-_2rem),transparent)]"
      : overflow
        ? "[mask-image:linear-gradient(to_right,#000_calc(100%_-_2rem),transparent)]"
        : scrolled && "[mask-image:linear-gradient(to_right,transparent,#000_1rem)]",
    className,
  );
  const tabClass = (selected: boolean) =>
    pill
      ? cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold pointer-coarse:min-h-11 pointer-coarse:min-w-11 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        fill && "flex-1",
        selected ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
      )
      : cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap border-b-2 px-1 pb-2.5 text-sm font-medium pointer-coarse:min-h-11 pointer-coarse:min-w-11 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        fill && "flex-1 pt-1",
        selected
          ? "border-foreground text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground",
      );
  const more = scrollable ? (
    <button type="button" aria-label={props.as === "nav" ? "More pages" : "More tabs"} disabled={!overflow} onClick={() => list?.scrollBy({ left: Math.max(160, list.clientWidth - 80), behavior: "smooth" })} className="flex min-h-11 w-11 shrink-0 items-center justify-center border-b border-border bg-background text-muted-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <ChevronRight aria-hidden className="size-4" />
    </button>
  ) : null;

  if (props.as === "nav") {
    return (
      <nav aria-label={label} className="flex min-w-0">
        <ul ref={setList} onFocus={revealFocused} className={listClass}>
          {props.tabs.map((tab) => {
            const selected = tab.value === value;
            return (
              <li key={tab.value} className="flex shrink-0">
                <Link href={tab.href} aria-current={selected ? "page" : undefined} className={tabClass(selected)}>
                  {tab.label}
                </Link>
              </li>
            );
          })}
        </ul>
        {more}
      </nav>
    );
  }

  const { id, controls, onValueChange, activation = "automatic", verticalArrowKeys = true } = props;
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const index = buttons.findIndex((button) => button === event.target);
    if (index < 0) return;
    const useVerticalArrows = activation === "automatic" && verticalArrowKeys;
    const next =
      event.key === "ArrowRight" || (useVerticalArrows && event.key === "ArrowDown")
        ? (index + 1) % tabs.length
        : event.key === "ArrowLeft" || (useVerticalArrows && event.key === "ArrowUp")
          ? (index - 1 + tabs.length) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : -1;
    if (next === -1) return;
    event.preventDefault();
    if (activation === "automatic") onValueChange(tabs[next].value);
    buttons[next].focus();
  }

  return (
    <div className="flex min-w-0">
      <div ref={setList} role="tablist" aria-label={label} onKeyDown={onKeyDown} onFocus={revealFocused} className={listClass}>
        {tabs.map((tab, index) => {
          const selected = tab.value === value;
          const shared = {
            role: "tab",
            id: id ? `${id}-tab-${tab.value}` : undefined,
            "aria-selected": selected,
            "aria-controls": controls ?? (id ? `${id}-panel-${tab.value}` : undefined),
            tabIndex: selected || (value === null && index === 0) ? 0 : -1,
            className: tabClass(selected),
          };
          return tab.href ? (
            <Link
              {...shared}
              key={tab.value}
              href={tab.href}
              onClick={opensInPlace(() => onValueChange(tab.value))}
              // A link answers Enter by itself; a tab answers Space too.
              onKeyDown={(event) => {
                if (event.key !== " ") return;
                event.preventDefault();
                event.currentTarget.click();
              }}
            >
              {tab.label}
            </Link>
          ) : (
            <button {...shared} key={tab.value} type="button" onClick={() => onValueChange(tab.value)}>
              {tab.label}
            </button>
          );
        })}
      </div>
      {more}
    </div>
  );
}
