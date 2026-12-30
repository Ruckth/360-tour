import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { useDialogFocus } from "@/lib/focus-return";
import { cn } from "@/lib/utils";
import { ignoreDialogPress } from "./ignore-dialog-press";
import { PanelRoot, useBackCloses } from "./panel-root";

export const Sheet = PanelRoot;
export const SheetTrigger = DialogPrimitive.Trigger;
export const SheetClose = DialogPrimitive.Close;
export const SheetPortal = DialogPrimitive.Portal;

export function SheetOverlay({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      className={cn(
        "fixed inset-0 z-50 bg-background/80 backdrop-blur-sm transition-opacity data-[state=closed]:opacity-0 data-[state=open]:opacity-100",
        className,
      )}
      {...props}
    />
  );
}

export function SheetContent({
  side = "right",
  className,
  children,
  header,
  headerClassName,
  showCloseButton = true,
  closeLabel,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onPointerDownOutside,
  onEscapeKeyDown,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  side?: "top" | "right" | "bottom" | "left";
  showCloseButton?: boolean;
  /** What the × says to a screen reader (default "Close"), for a sheet in another language. */
  closeLabel?: string;
  /**
   * The first child is the title row beside the ×. Keep header controls in that row
   * because later children span both columns below the × but precede it in tab order.
   * Without a header, SheetHeader reserves space for the corner ×.
   */
  header?: ReactNode;
  headerClassName?: string;
}) {
  const hasHeader = header !== undefined;
  const focus = useDialogFocus({
    onOpenAutoFocus(event) {
      onOpenAutoFocus?.(event);
      if (hasHeader && !event.defaultPrevented) focusPastClose(event);
    },
    onCloseAutoFocus,
  });
  useBackCloses(onEscapeKeyDown);
  return (
    <SheetPortal>
      <SheetOverlay />
      <DialogPrimitive.Content
        data-modal-content=""
        className={cn(
          // Scrolls on its own and keeps clear of notches and the home indicator.
          "fixed z-50 flex flex-col gap-4 overflow-y-auto overscroll-contain border-border bg-card p-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] text-card-foreground shadow-2xl outline-none transition ease-out data-[state=closed]:opacity-0 data-[state=open]:opacity-100",
          // Below the no-connection line (ConnectionStrip), which is 0 px high while there is a connection.
          side === "right" && "top-(--strip) bottom-0 right-0 h-full max-h-[calc(100%-var(--strip))] w-80 max-w-[calc(100vw-2rem)] border-l data-[state=closed]:translate-x-full data-[state=open]:translate-x-0",
          side === "left" && "top-(--strip) bottom-0 left-0 h-full max-h-[calc(100%-var(--strip))] w-80 max-w-[calc(100vw-2rem)] border-r data-[state=closed]:-translate-x-full data-[state=open]:translate-x-0",
          side === "top" && "inset-x-0 top-0 max-h-[calc(100dvh-2rem)] border-b data-[state=closed]:-translate-y-full data-[state=open]:translate-y-0",
          side === "bottom" && "inset-x-0 bottom-0 max-h-[calc(100dvh-max(1rem,env(safe-area-inset-top)))] rounded-t-2xl border-t data-[state=closed]:translate-y-full data-[state=open]:translate-y-0",
          className,
        )}
        {...props}
        {...focus}
        onPointerDownOutside={ignoreDialogPress(onPointerDownOutside)}
        onEscapeKeyDown={(event) => {
          onEscapeKeyDown?.(event);
          // Escape in an open menu closes the menu (it does that itself), not the panel around it.
          if (event.target instanceof Element && event.target.closest('[role="menu"]')) event.preventDefault();
        }}
      >
        {hasHeader && (
          // The zero minimum keeps a long word in a spanning row from widening the header.
          <div
            data-slot="sheet-header"
            className={cn(
              "grid grid-cols-[minmax(0,1fr)_minmax(0,auto)] items-start gap-x-3 gap-y-1.5 text-left pointer-coarse:gap-y-2 [&>:not(:first-child):not(:last-child)]:col-span-full",
              headerClassName,
            )}
          >
            {header}
            {showCloseButton ? (
              <SheetCloseButton className={HEADER_CLOSE} label={closeLabel} />
            ) : (
              // Share the slot so desk sheets also size the spacer to 44px.
              <span aria-hidden data-slot="sheet-close" className={cn(CLOSE_SIZE, HEADER_CLOSE)} />
            )}
          </div>
        )}
        {children}
        {!hasHeader && showCloseButton && <SheetCloseButton className="absolute end-2 top-[max(0.5rem,env(safe-area-inset-top))]" label={closeLabel} />}
      </DialogPrimitive.Content>
    </SheetPortal>
  );
}

const CLOSE_SIZE = "size-9 pointer-coarse:size-11";
// The × extends 8px below row 1, hence the 8px gap above the description on touch.
const HEADER_CLOSE = "col-start-2 row-start-1 -my-2 -me-2";

function SheetCloseButton({ className, label = "Close" }: { className: string; label?: string }) {
  return (
    <DialogPrimitive.Close data-slot="sheet-close" className={cn("inline-flex items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", CLOSE_SIZE, className)}>
      <X className="h-4 w-4" />
      <span className="sr-only">{label}</span>
    </DialogPrimitive.Close>
  );
}

// The header × precedes the body. Match Radix's initial focus, leaving the × as its fallback.
function focusPastClose(event: Event) {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  for (const el of event.currentTarget.querySelectorAll<HTMLElement>("*")) {
    if (el.tabIndex < 0 || el.dataset.slot === "sheet-close" || el.matches("a, :disabled, [hidden], input[type=hidden]")) continue;
    el.focus({ preventScroll: true });
    if (document.activeElement !== el) continue;
    if (el instanceof HTMLInputElement) el.select();
    event.preventDefault();
    return;
  }
}

// SheetContent carries the padding, so header and footer only add spacing.
export function SheetHeader({ className, ...props }: ComponentPropsWithoutRef<"div">) {
  return <div className={cn("flex flex-col gap-1.5 pe-10 text-left", className)} {...props} />;
}

export function SheetFooter({ className, ...props }: ComponentPropsWithoutRef<"div">) {
  return <div className={cn("mt-auto flex flex-col gap-2", className)} {...props} />;
}

export function SheetTitle({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title className={cn("text-lg font-semibold leading-tight text-foreground", className)} {...props} />;
}

export function SheetDescription({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description className={cn("text-sm text-muted-foreground", className)} {...props} />;
}
