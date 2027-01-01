import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode, type Ref } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useKeys } from "@/components/admin/calendar-keys";
import { type Arrow, goBeside } from "./beside";
import { HAND_MAIN } from "./Choice";

/** What the one filled button does. `off`: it says why nothing can be done yet. */
export type Main = { label: string; detail?: string; off?: boolean; run: () => void };

/**
 * The bar on the calendar's bottom edge, a sheet over the tab bar on a phone: who, what can be chosen or done, one
 * line about it, and one filled button. `wide`: the first part has the room, for a booking that is only looked at.
 */
export function Frame({ label, testid, wide = false, list = false, who, choices, line, main, busy = false, closeLabel, onClose, onSize, closeRef }: {
  label: string;
  testid: string;
  wide?: boolean;
  /** Its line is a list: what stands beside it is at its top. */
  list?: boolean;
  who: ReactNode;
  choices: ReactNode;
  line: ReactNode;
  main: Main | null;
  busy?: boolean;
  closeLabel: string;
  onClose: () => void;
  /** The bar is there, or takes more or less of the calendar than before. */
  onSize?: () => void;
  closeRef?: Ref<HTMLButtonElement>;
}) {
  const box = useRef<HTMLElement>(null);
  // Somebody else's change can give the button another meaning while a finger is on it: then it does nothing.
  const says = main ? `${main.label} ${main.detail ?? ""}` : "", pressed = useRef<string | null>(null);
  const go = ({ key }: KeyboardEvent) => goBeside(key as Arrow) ? undefined : false;
  useKeys({
    ArrowUp: go, ArrowDown: go, ArrowLeft: go, ArrowRight: go,
    // What was typed comes back with Undo on the message.
    Escape: busy ? undefined : onClose,
    // With the focus on a button Enter is that button's own.
    Enter: ({ target }) => {
      if (target !== document.body || !document.querySelector("[data-held-place], [data-week-held]")) return false;
      document.getElementById(HAND_MAIN)?.click();
    },
  });
  const sized = useRef(onSize);
  useEffect(() => { sized.current = onSize; });
  // What the bar takes, for the calendar on a phone and for the message above it.
  useEffect(() => {
    const node = box.current, page = document.documentElement.style;
    if (!node) return;
    const measure = () => {
      page.setProperty("--in-hand-bar", `${node.offsetHeight}px`);
      sized.current?.();
    };
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    measure();
    return () => {
      watch.disconnect();
      page.removeProperty("--in-hand-bar");
    };
  }, []);
  return (
    <section
      ref={box}
      aria-label={label}
      data-testid={testid}
      data-in-hand=""
      className={cn(
        // In a low window, or with large text, the calendar goes on below the screen: the bar stays on it, half of it at most.
        "@container z-30 max-h-[50dvh] shrink-0 overflow-y-auto overscroll-contain bg-card md:sticky md:bottom-0 md:border-t md:border-border",
        "max-md:fixed max-md:inset-x-0 max-md:bottom-[var(--admin-tab-bar,0px)] max-md:rounded-t-2xl max-md:shadow-[0_-8px_24px_-12px_rgb(0_0_0/0.35)]",
      )}
    >
      {/* It follows its own width: a phone, an iPad beside the menu, a computer. */}
      <div className={cn(
        "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-3 pt-2 pb-3 [grid-template-areas:'guest_close''choices_choices''line_line''main_main'] @min-[38rem]:gap-x-4 @min-[38rem]:px-5 @min-[62rem]:py-3",
        list && "items-start",
        wide
          ? "@min-[38rem]:grid-cols-[minmax(0,1fr)_auto_auto] @min-[38rem]:[grid-template-areas:'guest_main_close''choices_choices_choices''line_line_line'] @min-[62rem]:grid-cols-[minmax(0,1fr)_auto_auto_auto] @min-[62rem]:[grid-template-areas:'guest_choices_main_close''line_line_line_line']"
          : "@min-[38rem]:grid-cols-[minmax(0,1fr)_auto_auto] @min-[38rem]:[grid-template-areas:'guest_guest_close''choices_choices_choices''line_main_main'] @min-[62rem]:grid-cols-[minmax(9rem,15rem)_minmax(0,1fr)_auto_auto] @min-[62rem]:[grid-template-areas:'guest_choices_main_close''guest_line_main_close']",
      )}>
        <div className="min-w-0 [grid-area:guest]">{who}</div>
        <div className={cn("-mx-2 flex min-w-0 flex-wrap items-center [grid-area:choices]", wide && "@min-[62rem]:flex-nowrap")}>{choices}</div>
        <div className="min-w-0 [grid-area:line] empty:hidden">{line}</div>
        {main ? (
          // The button stays in reach while the rest is scrolled.
          <div className="sticky bottom-0 -mb-3 bg-card pb-3 [grid-area:main]">
          <Button
            id={HAND_MAIN}
            type="button"
            size="lg"
            data-testid={`${testid}-main`}
            aria-disabled={main.off}
            onPointerDown={() => { pressed.current = says; }}
            onClick={(event) => {
              const meant = event.detail === 0 || pressed.current === null || pressed.current === says;
              pressed.current = null;
              if (meant && !main.off) main.run();
            }}
            // Enter kept down on a choice goes no further than that choice.
            onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }}
            className={cn("h-auto min-h-12 w-full flex-col gap-0 px-5 py-2 whitespace-normal @min-[38rem]:w-auto @min-[38rem]:min-w-44 @min-[38rem]:max-w-72", busy ? "opacity-80" : main.off && "bg-muted text-muted-foreground shadow-none hover:bg-muted")}
          >
            <span className="flex items-center gap-2 text-sm">{busy ? <Spinner className="text-current" /> : null}{main.label}</span>
            {main.detail ? <span className="text-xs font-normal opacity-85">{main.detail}</span> : null}
          </Button>
          </div>
        ) : null}
        <Button ref={closeRef} variant="ghost" size="icon" className={cn("border-0 [grid-area:close]", wide && "self-start @min-[62rem]:self-center")} aria-label={closeLabel} disabled={busy} onClick={onClose}><X aria-hidden className="size-4" /></Button>
      </div>
    </section>
  );
}
