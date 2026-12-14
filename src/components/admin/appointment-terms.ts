import type { Doc } from "convex/_generated/dataModel";
import { formatOrderNumber } from "convex/shared/orderMath";
import { hasRangedPrice } from "convex/shared/serviceAddOns";
import { appointmentTermsLock } from "convex/shared/serviceRange";

type Appointment = Doc<"appointments">;

const SUBJECT = { service: ["The service", "the service"], "add-ons": ["Add-ons", "the add-ons"] } as const;

/**
 * Why the service or add-ons can't change now, in the sheet's words, or null: the server's rule
 * (appointmentTermsLock, then an open POS order charging the appointment, from its financials).
 */
export function termsLock(appointment: Appointment, what: keyof typeof SUBJECT, now: number, openOrderNumber: number | null | undefined): string | null {
  const [Subject, subject] = SUBJECT[what];
  switch (appointmentTermsLock(appointment, now)) {
    case "status": return `${Subject} can only change while the appointment is booked or arrived.`;
    case "paid": return `Already paid, so ${subject} can't change.`;
    case "refunded": return `Refunded, so ${subject} can't change.`;
    case "deposit": return `A deposit is paid, so ${subject} can't change.`;
    case "checkout": return `Checkout is in progress, so ${subject} can't change.`;
    case null: break;
  }
  return openOrderNumber == null ? null : `It’s on open order ${formatOrderNumber(openOrderNumber)}. Remove it from that order before changing ${subject}.`;
}

/**
 * Why the add-ons can't change now, or null. A service priced as a range since its add-ons were sold
 * still lets staff remove them; it only can't take new ones.
 */
export function addOnsLock(appointment: Appointment, service: Doc<"services"> | undefined, now: number, openOrderNumber: number | null | undefined): string | null {
  const lock = termsLock(appointment, "add-ons", now, openOrderNumber);
  if (lock) return lock;
  const ranged = appointment.rangeOffer || (service && hasRangedPrice(service) && !appointment.addOns?.length);
  return ranged ? "This service has a price range, so it can't take add-ons." : null;
}
