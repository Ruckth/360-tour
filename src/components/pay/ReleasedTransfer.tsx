"use client";

import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useQuery } from "convex/react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useTranslations } from "@/platform/intl";
import type { GuestTransferCheck } from "./TransferInstructions";

/**
 * The stay's latest transfer (the server sends no other), if it closed without the money and the
 * guest may have sent some, and it still concerns what the stay owes. Only `card_chosen` stays quiet:
 * the guest picked card on purpose. `not_sent` shows too, because paying happens in a banking app and
 * a guest who paid may never come back to tap "I've sent it"; its text is conditional ("if you did
 * send money"). `stay_changed` closes because the amount changed, so it shows whatever is due now.
 * Any other check shows only while its amount is still the amount due: once the guest has paid
 * another way, a later balance is a new matter.
 */
export function releasedTransfer(check: GuestTransferCheck | null, amountDue: number) {
  if (check?.state !== "closed" || check.closeReason === "card_chosen") return null;
  return check.closeReason === "stay_changed" || check.amountMinor === amountDue ? check : null;
}

/** Why the transfer was closed: this page is the only place the guest learns it (no email goes out). */
export function ReleasedTransferNotice({ check, className }: { check: GuestTransferCheck; className?: string }) {
  const t = useTranslations("Pay");
  return <Alert role="status" className={className}><AlertDescription>{t(`closed.${check.closeReason ?? "not_found"}`)}</AlertDescription></Alert>;
}

/**
 * For a stay that can no longer be paid. Closing a sent transfer after the date hold ran out cancels
 * the stay, so a release usually ends it, and the page would otherwise say only that the hold ended.
 */
export function ReleasedTransferOnClosedStay({ bookingId, accessToken, amountDue, className }: {
  bookingId: Id<"bookings">;
  accessToken: string;
  amountDue: number;
  className?: string;
}) {
  const options = useQuery(api.bookings.transferChecks.stayPayOptions, { bookingId, accessToken });
  const check = releasedTransfer(options?.transfer.check ?? null, amountDue);
  return check ? <ReleasedTransferNotice check={check} className={className} /> : null;
}
