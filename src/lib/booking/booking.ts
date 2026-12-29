import type { RangedPrice } from "convex/shared/rangedPrice";
import type { Property } from "@/lib/data/properties";

export type BookingProperty = Property & {
  _id?: string;
  slug: string;
  currency: string;
  rangedPrice?: RangedPrice;
  directDiscountPercent: number;
  source: "live";
};

/** Two steps: the stay (villa, dates, party), then contact details with the price and Pay. */
export type BookingStep = "select" | "info";

export const bookingSteps: { key: BookingStep; label: string }[] = [
  { key: "select", label: "Villa, dates & guests" },
  { key: "info", label: "Details & pay" },
];

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export const isValidName = (name: string) => name.trim().length >= 2;

/** `phone` is the parsed E.164 value (see `guestPhoneE164`); empty when the draft is not a valid number. */
export function isValidGuestInfo(name: string, email: string, phone: string): boolean {
  return isValidName(name) && isValidEmail(email) && /^\+[1-9]\d{6,14}$/.test(phone);
}

/** The details step opens once the stay (villa, dates and party size) is valid. */
export function getHighestAllowedStepIndex({
  selectValid,
  guestsValid,
}: {
  selectValid: boolean;
  guestsValid: boolean;
}) {
  return selectValid && guestsValid ? 1 : 0;
}

/** A whole-number URL count; absent, blank or malformed values are missing (Number("") is 0). */
function urlCount(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const count = Number(value);
  return Number.isFinite(count) ? Math.floor(count) : undefined;
}

/**
 * Starting party from booking-link params. Explicit adults/children win; adults are derived
 * from the total guest count only when the adults value is missing. With no party in the link
 * the stay starts for two adults, or fewer when the villa sleeps fewer. Capacity is checked later.
 */
export function initialGuestCounts({ guests, adults, children, maxGuests }: { guests: string; adults: string; children: string; maxGuests?: number }) {
  const childCount = Math.max(0, urlCount(children) ?? 0);
  const explicitAdults = urlCount(adults);
  const totalGuests = urlCount(guests);
  const defaultAdults = Math.min(2, (maxGuests ?? 2) - childCount);
  return {
    adults: Math.max(1, explicitAdults ?? (totalGuests !== undefined ? Math.max(1, totalGuests) - childCount : defaultAdults)),
    children: childCount,
  };
}

/** Why `bookings.create` refused the stay as asked (ConvexError `{ code: 'stay_refused', reason }`). */
export type StayRefusal =
  | { code: "dates_unavailable" }
  | { code: "min_nights"; minNights: number }
  | { code: "too_far_ahead"; maxAdvanceDays: number }
  | { code: "same_day_closed" }
  | { code: "villa_unavailable" };

/** A whole number of at least one, as a rule value must be; anything else is not trusted. */
const ruleValue = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1;

/** The refusal reason of a failed booking write, or null when the failure was unexpected. */
export function stayRefusal(error: unknown): StayRefusal | null {
  if (!error || typeof error !== "object" || !("data" in error)) return null;
  const data = (error as { data?: unknown }).data;
  if (!data || typeof data !== "object" || (data as { code?: unknown }).code !== "stay_refused") return null;
  const reason = (data as { reason?: unknown }).reason as Partial<{ code: unknown; minNights: unknown; maxAdvanceDays: unknown }> | undefined;
  switch (reason?.code) {
    case "dates_unavailable":
    case "same_day_closed":
    case "villa_unavailable":
      return { code: reason.code };
    case "min_nights":
      return ruleValue(reason.minNights) ? { code: "min_nights", minNights: reason.minNights } : null;
    case "too_far_ahead":
      return ruleValue(reason.maxAdvanceDays) ? { code: "too_far_ahead", maxAdvanceDays: reason.maxAdvanceDays } : null;
    default:
      return null;
  }
}
