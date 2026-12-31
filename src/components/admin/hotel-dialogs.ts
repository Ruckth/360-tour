import { useEffect } from "react";
import { whenIdle } from "@/components/admin/customer-visit/load/when-idle";
import { wantStay } from "@/components/admin/in-hand/stay-load";
import { lazySheet } from "./lazy-sheet";

/**
 * What Hotel bookings opens on a tap. Together they weigh more than the calendar, so none of it is in the page.
 * What the desk opens all day is fetched as soon as the calendar shows; the ⋯ tools as their menu opens.
 */
export const NewBookingDialog = lazySheet(() => import("./NewBookingDialog"), "NewBookingDialog", { title: "New booking", className: "max-sm:h-dvh max-sm:max-h-dvh sm:max-w-2xl" });
export const BookingSheet = lazySheet(() => import("./BookingSheet"), "BookingSheet");
export const DateBlockDialog = lazySheet(() => import("./DateBlockDialog"), "DateBlockDialog", { title: "Block dates" });
export const RecordPaymentDialog = lazySheet(() => import("./BookingFinancials"), "RecordPaymentDialog", { title: "Record a payment taken elsewhere" });
export const CancelStayDialog = lazySheet(() => import("./BookingCorrectionDialogs"), "CancelStayDialog", { title: "Cancel this stay?" });
export const LeavingEarlyDialog = lazySheet(() => import("./LeavingEarlyDialog"), "LeavingEarlyDialog", { title: "Leaving early" });
export const NewAppointmentDialog = lazySheet(() => import("./NewAppointmentDialog"), "NewAppointmentDialog", { title: "Book spa", className: "lg:max-w-4xl" });
export const IcalSourcesDialog = lazySheet(() => import("./IcalSourcesDialog"), "IcalSourcesDialog", { title: "Calendar links", className: "sm:max-w-2xl" });
export const OtaRatesDialog = lazySheet(() => import("./OtaRatesDialog"), "OtaRatesDialog", { title: "OTA rates", className: "sm:max-w-2xl" });
export const BookingCleanupDialog = lazySheet(() => import("./BookingCleanupDialog"), "BookingCleanupDialog", { title: "Clean up test bookings", className: "sm:max-w-2xl" });

const fetch = (...parts: { preload: () => Promise<void> }[]) => () => { for (const part of parts) void part.preload(); };

/** Once the calendar shows its stays and the browser is idle, so a first tap opens at once and nothing waits for it. */
export function useDeskDialogs(shown: boolean) {
  useEffect(() => shown ? whenIdle(fetch(NewBookingDialog, BookingSheet, DateBlockDialog, RecordPaymentDialog, CancelStayDialog, NewAppointmentDialog)) : undefined, [shown]);
  // The bar too: somebody who presses N and types on loses no letter.
  useEffect(() => shown ? whenIdle(wantStay) : undefined, [shown]);
}
export const fetchToolDialogs = fetch(IcalSourcesDialog, OtaRatesDialog, BookingCleanupDialog);
