import { Menu } from "@base-ui/react/menu";
import { useCallback, type RefObject } from "react";
import { GUIDE_LIST, type GuideId } from "convex/shared/guides/list";
import { GUIDE_TEXT, useGuideLanguage } from "./guide-text";
import { warmFrame } from "./frame-files";

/** The names of a page's guides under its How to button. Arrives with the first page that has more than one. */
export function HowToMenu({ guides, button, open, onOpenChange, onPick }: {
  guides: GuideId[]; button: RefObject<HTMLButtonElement | null>; open: boolean; onOpenChange: (open: boolean) => void; onPick: (guide: GuideId) => void;
}) {
  const [language] = useGuideLanguage();
  // Opened by the button and not by the menu's own trigger, so the first name is given the keyboard here.
  const first = useCallback((item: HTMLElement | null) => { if (item) requestAnimationFrame(() => item.focus()); }, []);
  return (
    <Menu.Root open={open} onOpenChange={onOpenChange}>
      <Menu.Portal>
        <Menu.Positioner className="z-50 outline-none" anchor={button} align="end" sideOffset={6}>
          <Menu.Popup lang={language} aria-label={GUIDE_TEXT.howTo[language]} finalFocus={button} className="max-h-(--available-height) max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl outline-none">
            {guides.map((id, at) => (
              <Menu.Item key={id} ref={at ? undefined : first} onClick={() => onPick(id)} onPointerEnter={({ pointerType }) => { if (pointerType === "mouse") warmFrame(id); }}
                className="flex min-h-11 cursor-default items-center rounded-md px-3 text-sm font-medium outline-none select-none data-highlighted:bg-muted">
                {GUIDE_LIST[id].title[language]}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
