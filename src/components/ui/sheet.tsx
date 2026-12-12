import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { useDialogFocus } from "@/lib/focus-return";
import { cn } from "@/lib/utils";

export const Sheet = DialogPrimitive.Root;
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
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  side?: "top" | "right" | "bottom" | "left";
  showCloseButton?: boolean;
  /**
   * The title first (SheetTitle, or a row holding it and a badge), then the description and anything
   * else. The title sits beside the × in its own column, so no title or padding can run under it;
   * what follows runs full width below. Without a header the × floats in the corner over the
   * children, and SheetHeader keeps room for it.
   */
  header?: ReactNode;
  /** The header's own classes, such as its padding and bottom border. */
  headerClassName?: string;
}) {
  const focus = useDialogFocus({
    onOpenAutoFocus: header === undefined ? onOpenAutoFocus : (event) => {
      onOpenAutoFocus?.(event);
      if (!event.defaultPrevented) focusPastClose(event);
    },
    onCloseAutoFocus,
  });
  return (
    <SheetPortal>
      <SheetOverlay />
      <DialogPrimitive.Content
        data-modal-content=""
        className={cn(
          // Scrolls on its own and keeps clear of notches and the home indicator.
          "fixed z-50 flex flex-col gap-4 overflow-y-auto overscroll-contain border-border bg-card p-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] text-card-foreground shadow-2xl outline-none transition ease-out data-[state=closed]:opacity-0 data-[state=open]:opacity-100",
          side === "right" && "inset-y-0 right-0 h-full w-80 max-w-[calc(100vw-2rem)] border-l data-[state=closed]:translate-x-full data-[state=open]:translate-x-0",
          side === "left" && "inset-y-0 left-0 h-full w-80 max-w-[calc(100vw-2rem)] border-r data-[state=closed]:-translate-x-full data-[state=open]:translate-x-0",
          side === "top" && "inset-x-0 top-0 max-h-[calc(100dvh-2rem)] border-b data-[state=closed]:-translate-y-full data-[state=open]:translate-y-0",
          side === "bottom" && "inset-x-0 bottom-0 max-h-[calc(100dvh-max(1rem,env(safe-area-inset-top)))] rounded-t-2xl border-t data-[state=closed]:translate-y-full data-[state=open]:translate-y-0",
          className,
        )}
        {...props}
        {...focus}
      >
        {header === undefined ? null : (
          // The header's first child shares row 1 with the × (last); the rest span both columns below.
          // A minmax(0,auto) track, not auto, so a long word below can't widen the header.
          <div data-slot="sheet-header" className={cn("grid grid-cols-[minmax(0,1fr)_minmax(0,auto)] items-start gap-x-3 gap-y-1.5 text-left pointer-coarse:gap-y-2 [&>:not(:first-child):not(:last-child)]:col-span-full", headerClassName)}>
            {header}
            {/* While hidden, a space its size keeps the title from reflowing. */}
            {showCloseButton ? <SheetCloseButton className={HEADER_CLOSE} /> : <span aria-hidden className={cn(CLOSE_SIZE, HEADER_CLOSE)} />}
          </div>
        )}
        {children}
        {showCloseButton && header === undefined ? <SheetCloseButton className="absolute end-2 top-[max(0.5rem,env(safe-area-inset-top))]" /> : null}
      </DialogPrimitive.Content>
    </SheetPortal>
  );
}

const CLOSE_SIZE = "size-9 pointer-coarse:size-11";
/**
 * In the header: row 1, column 2, pulled 8px into the header's padding at the top and end so it sits
 * near the corner. It also reaches 8px below its share of row 1: a one-line title plus the 6px row
 * gap clears that on fine pointers, the 8px gap on coarse ones, so the description below never
 * meets it.
 */
const HEADER_CLOSE = "col-start-2 row-start-1 -my-2 -me-2";

function SheetCloseButton({ className }: { className: string }) {
  return (
    <DialogPrimitive.Close data-slot="sheet-close" className={cn("inline-flex items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", CLOSE_SIZE, className)}>
      <X className="h-4 w-4" />
      <span className="sr-only">Close</span>
    </DialogPrimitive.Close>
  );
}

/**
 * Radix focuses the first tabbable element on open (skipping links, selecting a text input's text).
 * The corner × comes last, so focus starts on the sheet's first control. The header's × comes before
 * the body, so this skips it to keep that start; when the × is the only control, Radix focuses it.
 */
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
