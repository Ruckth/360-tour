import * as DialogPrimitive from "@radix-ui/react-dialog";
import type { ComponentPropsWithoutRef } from "react";
import { ignoreDialogPress } from "@/components/ui/ignore-dialog-press";
import { useBackCloses } from "@/components/ui/panel-root";
import { SheetOverlay, SheetPortal } from "@/components/ui/sheet";
import { useDialogFocus } from "@/lib/focus-return";
import { cn } from "@/lib/utils";

/** Desk sheets keep the calendar visible on iPad without changing the shared sheet primitive. */
export function DeskSheetContent({
  className,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onPointerDownOutside,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  showCloseButton?: false;
}) {
  const { showCloseButton: _showCloseButton, ...contentProps } = props;
  const focus = useDialogFocus({ onOpenAutoFocus, onCloseAutoFocus });
  useBackCloses(props.onEscapeKeyDown);
  void _showCloseButton;
  return (
    <SheetPortal>
      <SheetOverlay className="sm:bg-black/20 sm:backdrop-blur-none" />
      <DialogPrimitive.Content
        data-modal-content=""
        className={cn(
          "fixed top-(--strip) right-0 bottom-0 z-50 flex h-full max-h-[calc(100%-var(--strip))] flex-col gap-4 overflow-y-auto overscroll-contain border-l border-border bg-card p-5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] text-card-foreground shadow-2xl outline-none",
          className,
        )}
        {...contentProps}
        {...focus}
        onPointerDownOutside={ignoreDialogPress(onPointerDownOutside)}
      />
    </SheetPortal>
  );
}
