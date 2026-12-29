import * as DialogPrimitive from "@radix-ui/react-dialog";
import { createContext, use, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { openPanel, type Panel } from "@/platform/panel-history";

type EscapeHandler = ((event: KeyboardEvent) => void) | undefined;
type PanelState = { panel: Panel; open: boolean; backCloses: boolean; onEscapeKeyDown: (handler: EscapeHandler) => void };
const PanelContext = createContext<PanelState | null>(null);

/**
 * The root of every `Sheet` and `Dialog`: Radix's, and browser Back closes it as Escape would (see
 * `panel-history.ts`), so a panel that asks before it closes, or won't close while it saves, does so on
 * Back too, and a question answers No. `backCloses={false}` leaves Back to the page, for a panel that
 * must not take part.
 */
export function PanelRoot({ open: openProp, defaultOpen = false, onOpenChange, backCloses = true, ...props }: ComponentPropsWithoutRef<typeof DialogPrimitive.Root> & { backCloses?: boolean }) {
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const open = openProp ?? ownOpen;
  const outer = use(PanelContext)?.panel ?? null;
  const setOpen = (next: boolean) => {
    setOwnOpen(next);
    onOpenChange?.(next);
  };
  const latest = useRef(setOpen);
  useEffect(() => {
    latest.current = setOpen;
  });
  const onEscape = useRef<EscapeHandler>(undefined);
  const panel = useMemo<Panel>(() => ({
    within: outer,
    close() {
      const escape = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
      onEscape.current?.(escape);
      if (!escape.defaultPrevented) latest.current(false);
    },
  }), [outer]);
  const state = useMemo(() => ({ panel, open, backCloses, onEscapeKeyDown: (handler: EscapeHandler) => { onEscape.current = handler; } }), [backCloses, open, panel]);
  return (
    <PanelContext value={state}>
      <DialogPrimitive.Root open={open} onOpenChange={setOpen} {...props} />
    </PanelContext>
  );
}

/** In the content of a sheet or dialog: while it is open, Back closes it, asking `onEscapeKeyDown` first. */
export function useBackCloses(onEscapeKeyDown: EscapeHandler) {
  const state = use(PanelContext);
  const taking = state?.open && state.backCloses ? state.panel : null;
  useLayoutEffect(() => {
    state?.onEscapeKeyDown(onEscapeKeyDown);
  });
  useLayoutEffect(() => (taking ? openPanel(taking) : undefined), [taking]);
}
