import { Check, ChevronDown, Search } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export const HAND_MAIN = "hand-main";
/** The bar's one filled button. */
export const focusMain = () => document.getElementById(HAND_MAIN)?.focus({ preventScroll: true });

/**
 * One choice in the bar: plain words with a small arrow, quiet while it is at its usual value. What can be chosen
 * opens above it.
 */
export function Choice({ label, value, quiet = false, icon, open, onOpenChange, chose = false, wide = false, disabled, children }: {
  /** What it is about, for a screen reader: "Length". */
  label: string;
  value: ReactNode;
  quiet?: boolean;
  icon?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Closed by a choice: Enter then means the main button. Else the focus goes back to this choice. */
  chose?: boolean;
  wide?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={value && typeof value === "string" ? `${label}: ${value}` : label}
          className={cn(
            "flex min-h-9 min-w-0 items-center gap-1.5 rounded-lg px-2 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted disabled:opacity-60 pointer-coarse:min-h-11 pointer-coarse:min-w-11",
            quiet ? "text-muted-foreground" : "font-semibold", !value && "justify-center",
          )}
        >
          {icon}
          {value ? <span className="min-w-0 break-words">{value}</span> : null}
          {value ? <ChevronDown aria-hidden className="size-3.5 shrink-0 opacity-60" /> : null}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top" align="start" collisionPadding={8} aria-label={label}
        // Without a keyboard on screen the list stays in sight; a finger taps the field to type.
        onOpenAutoFocus={(event) => { if (window.matchMedia("(pointer: coarse)").matches) event.preventDefault(); }}
        onCloseAutoFocus={(event) => {
          // What was chosen opened a window: the focus is in there, and stays.
          if (document.querySelector("[data-modal-content][data-state=open]")) event.preventDefault();
          else if (chose) { event.preventDefault(); focusMain(); }
        }}
        className={cn("p-1.5", wide ? "w-[22.5rem]" : "w-80")}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** Arrow keys, Home and End move between the lines of an open choice. */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const lines = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input[type=search]")], at = lines.indexOf(document.activeElement as HTMLElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? lines.length - 1 : at + (event.key === "ArrowDown" ? 1 : -1);
  if (!lines[next]) return;
  event.preventDefault();
  lines[next].focus();
}

export type Line = { value: string; label: string; detail?: string; note?: string; good?: boolean; group?: string; icon?: ReactNode; disabled?: boolean };

/** The lines of a choice. A tick marks the chosen one; a long list can be searched. */
export function Lines({ label, lines, value, onChoose, searchable = false, search, empty = "Nothing matches." }: {
  label: string;
  lines: readonly Line[];
  value: string | undefined;
  onChoose: (value: string) => void;
  searchable?: boolean;
  /** A search somebody else answers: `lines` are what it found. `first`: the line Enter goes to. */
  search?: { words: string; value: string; onChange: (value: string) => void; first?: string };
  empty?: string;
}) {
  const id = useId(), [own, setOwn] = useState(""), query = search?.value ?? own, setQuery = search?.onChange ?? setOwn, text = search ? "" : query.trim().toLowerCase();
  const shown = text ? lines.filter((line) => `${line.label} ${line.group ?? ""}`.toLowerCase().includes(text)) : lines;
  const words = search?.words ?? "Search", found = useRef<HTMLDivElement>(null);
  const to = search ? search.first : shown[0]?.value, goTo = (line: string) => found.current?.querySelector<HTMLElement>(`button[data-line="${CSS.escape(line)}"]`)?.focus();
  // Enter pressed before the answer came: it goes there once it has.
  const goes = useRef(false);
  useEffect(() => {
    if (!goes.current || to === undefined) return;
    goes.current = false;
    goTo(to);
  }, [to]);
  // A long list opens where the chosen line is, once its place on the screen is known.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const list = found.current?.closest<HTMLElement>("[role=dialog]"), line = found.current?.querySelector("button[aria-pressed=true]");
      const below = list && line ? line.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom : 0;
      if (list && below > 0) list.scrollTop += below + list.clientHeight / 2;
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div ref={found} role="group" aria-label={label} onKeyDown={moveFocus} className="grid gap-0.5">
      {searchable || search ? (
        <label className="mb-1 flex items-center gap-2 rounded-lg border border-input px-2.5 focus-within:border-ring">
          <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="sr-only">{words}</span>
          <input
            type="search" id={id} value={query} maxLength={100} autoComplete="off" onChange={(event) => { goes.current = false; setQuery(event.target.value); }} placeholder={words}
            // Enter goes to what was found; a second one takes it, so a name that is still being looked for takes nobody.
            // Without preventDefault the browser presses the line that just got the focus.
            onKeyDown={(event) => { if (event.key !== "Enter") return; event.preventDefault(); if (to === undefined) goes.current = true; else goTo(to); }}
            className="h-10 w-full min-w-0 bg-transparent text-base outline-none sm:text-sm"
          />
        </label>
      ) : null}
      {shown.map((line, i) => (
        <div key={line.value} className="contents">
          {line.group && line.group !== shown[i - 1]?.group ? <p className="px-2.5 pt-2 pb-1 text-xs text-muted-foreground">{line.group}</p> : null}
          <button
            type="button"
            data-line={line.value}
            aria-pressed={line.value === value}
            disabled={line.disabled}
            onClick={() => onChoose(line.value)}
            className="flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          >
            {line.icon}
            <span className="min-w-0 flex-1 break-words">
              <span className={cn("block", line.value === value && "font-semibold")}>{line.label}</span>
              {line.detail ? <span className="block text-xs text-muted-foreground">{line.detail}</span> : null}
            </span>
            {line.note ? <span className={cn("shrink-0 text-xs tabular-nums", line.good ? "font-semibold text-emerald-800 dark:text-emerald-300" : "text-muted-foreground")}>{line.note}</span> : null}
            <Check aria-hidden className={cn("size-4 shrink-0", line.value !== value && "invisible")} />
          </button>
        </div>
      ))}
      {!shown.length && empty ? <p className="px-2.5 py-3 text-sm text-muted-foreground">{empty}</p> : null}
    </div>
  );
}

/** What the bar can do in place of what is in the hand, at the end of an open choice. */
export function Instead({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <button type="button" onClick={onClick} className="min-h-11 rounded-lg px-2.5 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">{children}</button>;
}

export type Swatch = { swatch: string; words: string };
/** What the colours on the calendar mean. */
export function Swatches({ rows, className }: { rows: readonly Swatch[]; className: string }) {
  return (
    <ul className={cn("grid gap-2", className)}>
      {rows.map(({ swatch, words }) => <li key={words} className="flex items-start gap-2.5"><span aria-hidden className={cn("mt-0.5 h-4 w-6 shrink-0 rounded-sm", swatch)} />{words}</li>)}
    </ul>
  );
}
