import type { ComponentProps, KeyboardEvent } from "react";
import { SheetForm } from "@/components/admin/marketing/MarketingBits";
import styles from "./PurchasingForm.module.css";
import { useOpeningGuard } from "./use-opening-guard";

/** Dialogs opened from the form keep their own Enter. */
function keepEnterFromPosting(event: KeyboardEvent<HTMLElement>) {
  if (event.key === "Enter" && event.target instanceof HTMLInputElement && event.currentTarget.contains(event.target)) event.preventDefault();
}

/**
 * The form of a Stock › Purchasing sheet: `SheetForm` whose buttons always fit their words on a phone.
 * `filledIn`: the sheet opens ready to post, with nothing to undo, so Enter in a field never posts it. A barcode scanner
 * ends every scan with Enter; only the button posts.
 * `opensReady`: the button can post what the sheet filled in, so a double tap that opened it is ignored for a moment.
 * Pass `false` while that data is still on its way.
 */
export function PurchasingForm({ filledIn = false, opensReady = filledIn, onSubmit, ...form }:
  ComponentProps<typeof SheetForm> & { filledIn?: boolean; opensReady?: boolean }) {
  const justOpened = useOpeningGuard(opensReady);
  return (
    <div className={`${styles.form} contents`} onKeyDown={filledIn ? keepEnterFromPosting : undefined}>
      <SheetForm {...form} onSubmit={(event) => (justOpened() ? event.preventDefault() : onSubmit(event))} />
    </div>
  );
}
