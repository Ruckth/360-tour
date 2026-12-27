import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { GUIDE_LIST, type GuideId } from "convex/shared/guides/list";
import { GUIDE_TEXT, useGuideLanguage } from "./guide-text";
import { warmFrame } from "./frame-files";

/**
 * The names of a page's guides under its How to button. Arrives with the first page that has more than one.
 * Written by hand: a menu from the component library, loaded this late, splits a file that every admin page loads.
 */
export function HowToMenu({ guides, button, onClose, onPick }: {
  guides: GuideId[]; button: RefObject<HTMLButtonElement | null>; onClose: () => void; onPick: (guide: GuideId) => void;
}) {
  const [language] = useGuideLanguage(), menu = useRef<HTMLDivElement>(null);
  const items = () => [...menu.current!.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
  const leave = () => { button.current?.focus({ preventScroll: true }); onClose(); };
  // In the top layer, so no panel around the button can cut it off or move it; it opens on the roomier side.
  useLayoutEffect(() => {
    const list = menu.current!, at = button.current!.getBoundingClientRect();
    list.showPopover?.();
    const below = window.innerHeight - at.bottom - 14, above = at.top - 14, up = below < list.scrollHeight && above > below;
    Object.assign(list.style, {
      maxHeight: `${up ? above : below}px`,
      top: `${up ? at.top - 6 - Math.min(list.scrollHeight, above) : at.bottom + 6}px`,
      left: `${Math.max(8, Math.min(at.right - list.offsetWidth, window.innerWidth - list.offsetWidth - 8))}px`,
    });
    // Came late, and the reader is typing somewhere else by now: leave them there.
    if (document.activeElement === button.current) items()[0]?.focus({ preventScroll: true });
  }, [button]);
  // A press elsewhere closes it, and so does anything that moves the button from under it.
  useEffect(() => {
    const outside = (event: Event) => { if (!menu.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node)) onClose(); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", onClose);
    };
  }, [button, onClose]);
  const onKeyDown = (event: KeyboardEvent) => {
    const all = items(), at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[event.key];
    if (to !== undefined) { event.preventDefault(); all.at(to % all.length)?.focus(); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); leave(); }
    // Tab goes on from the button, as if the list had not been there.
    else if (event.key === "Tab") leave();
  };
  return (
    <div ref={menu} popover="manual" role="menu" lang={language} aria-label={GUIDE_TEXT.howTo[language]} onKeyDown={onKeyDown}
      className="fixed inset-auto z-50 m-0 w-max max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl">
      {guides.map((id) => (
        <button key={id} type="button" role="menuitem" tabIndex={-1} onClick={() => { leave(); onPick(id); }}
          onPointerEnter={(event) => { if (event.pointerType === "mouse") { event.currentTarget.focus({ preventScroll: true }); warmFrame(id); } }}
          className="flex min-h-11 w-full cursor-default items-center rounded-md px-3 text-left text-sm font-medium outline-none select-none focus:bg-muted">
          {GUIDE_LIST[id].title[language]}
        </button>
      ))}
    </div>
  );
}
