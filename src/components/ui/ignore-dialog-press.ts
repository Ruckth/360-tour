import type { DialogContentProps } from "@radix-ui/react-dialog";

type PressOutside = NonNullable<DialogContentProps["onPointerDownOutside"]>;

/**
 * For the `onPointerDownOutside` of a sheet or dialog: a press on another dialog (a question asked over this one) is
 * not a press outside this one. On touch screens Radix reports it only at its click, when the pop-up it answered has
 * already closed and this layer counts as the top one again, so it would close or ask a second time.
 */
export const ignoreDialogPress = (own?: PressOutside): PressOutside => (event) => {
  own?.(event);
  const target = event.detail.originalEvent.target;
  if (target instanceof Element && target.closest("[data-modal-content]")) event.preventDefault();
};
