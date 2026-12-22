import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { MOBILE_KEYBOARD_THRESHOLD } from "@/components/chat/session/keyboard-viewport";
import { Button } from "@/components/ui/button";
import { entryOf, keepClearOf, nextEntry } from "./count-entry-focus";
import type { CountCopy } from "./count-errors";
import type { NextWait } from "./use-next-wait";

/** The bar and a little air: what a box must clear above the keyboard. */
const BAR_PX = 72;
/** A tap on the bar may take the focus off the box before it counts as a tap. */
const LEAVE_MS = 200;

/**
 * Height of the page a fixed bar is placed in. An iPhone lowers innerHeight while its keyboard is up, down to what is
 * still visible, and Android leaves its hidden address bar out of clientHeight: the larger one is right on both.
 */
const pageHeight = () => Math.max(window.innerHeight, document.documentElement.clientHeight);

/** Height the keyboard takes from the screen. A pinch zoom also shrinks what is visible, so the scale is taken out. */
function keyboardHeight() {
  const viewport = window.visualViewport;
  return viewport ? Math.max(0, Math.round(pageHeight() - viewport.height * viewport.scale)) : 0;
}

/** How much of the page's foot the keyboard covers now: less than its height once the phone moved the page up for a low box. */
function keyboardInset() {
  const viewport = window.visualViewport;
  return viewport ? Math.max(0, Math.round(pageHeight() - (viewport.offsetTop + viewport.height))) : 0;
}

function onViewport(change: () => void) {
  const viewport = window.visualViewport;
  viewport?.addEventListener("resize", change);
  viewport?.addEventListener("scroll", change);
  return () => {
    viewport?.removeEventListener("resize", change);
    viewport?.removeEventListener("scroll", change);
  };
}

/**
 * "Next" above the on-screen keyboard while a count box has the focus. The iPhone number pad has no Enter key, so
 * without it every next box takes a tap. Nothing shows with a hardware keyboard, where Enter does the same.
 * Render it at the end of what scrolls: it adds room there, so the last box can come up from behind it. Inside a
 * dialog it must be rendered by the dialog, or a tap on it counts as a tap outside.
 */
export function CountNextBar({ t, more = false, wait = null, onNext }: {
  t: CountCopy;
  /** Boxes are still to load after the last one on the page. */
  more?: boolean;
  /** Next was asked for and its box isn't here yet. */
  wait?: NextWait | null;
  /** Same as Enter in the box. */
  onNext: (from: HTMLInputElement) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<HTMLInputElement | null>(null);
  const inset = useSyncExternalStore(onViewport, keyboardInset, () => 0);
  const keyboard = useSyncExternalStore(onViewport, keyboardHeight, () => 0);
  const open = box !== null && keyboard > MOBILE_KEYBOARD_THRESHOLD;

  useEffect(() => {
    let leaving = 0;
    function onFocusIn(event: FocusEvent) {
      if (event.target instanceof Node && bar.current?.contains(event.target)) return;
      window.clearTimeout(leaving);
      setBox(entryOf(event.target));
    }
    function onFocusOut() {
      window.clearTimeout(leaving);
      leaving = window.setTimeout(() => setBox(null), LEAVE_MS);
    }
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      window.clearTimeout(leaving);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  // The bar takes the strip the browser scrolled the box into. Once per box, so it never fights a finger.
  useEffect(() => {
    if (open && box) keepClearOf(box, keyboardInset() + BAR_PX);
  }, [open, box]);

  if (!open) return null;
  const done = !more && !nextEntry(box);
  return (
    <>
      <div aria-hidden style={{ height: keyboard + BAR_PX }} />
      {createPortal(
        <div
          ref={bar}
          data-testid="count-next-bar"
          className="pointer-events-auto fixed inset-x-0 z-[60] flex justify-end border-t border-border bg-background px-3 py-1.5"
          style={{ bottom: inset }}
          // The box keeps the focus, so the keyboard stays up.
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
        >
          {wait?.slow ? (
            <>
              <span className="mr-auto self-center text-sm text-muted-foreground">{t("entry.notLoaded")}</span>
              <Button type="button" variant="outline" className="min-h-11 min-w-28" onClick={wait.retry}>{t("save.retry")}</Button>
            </>
          ) : (
            // Not `disabled`: a tap on a disabled button could take the focus, and the keyboard, away.
            <Button type="button" className="min-h-11 min-w-28" aria-disabled={wait ? true : undefined} onClick={() => {
              if (wait) return;
              if (done) box.blur();
              else onNext(box);
            }}>
              {wait ? t("entry.loading") : done ? t("entry.done") : t("entry.next")}
            </Button>
          )}
          {/* Safari leaves a gap above its keys: no page shows through it, and a tap just under Next presses nothing. */}
          <div aria-hidden className="absolute inset-x-0 top-full bg-background" style={{ height: inset }} />
        </div>,
        document.body,
      )}
    </>
  );
}

/** Under the list while Next waits, for a hardware keyboard too: what is happening, and Retry when it takes long. */
export function NextWaitNotice({ t, wait }: { t: CountCopy; wait: NextWait }) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-2" data-testid="count-next-wait">
      <p role="status" className="text-sm text-muted-foreground">{wait.slow ? t("entry.notLoaded") : t("entry.waiting")}</p>
      {wait.slow ? <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={wait.retry}>{t("save.retry")}</Button> : null}
    </div>
  );
}
