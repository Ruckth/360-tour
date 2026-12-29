import { useEffect, type RefObject } from "react";
import { useConvex } from "convex/react";
import { api } from "convex/_generated/api";
import { randomSecret } from "convex/shared/displayTokens";
import { localizeHref } from "@/i18n/routing";
import { isValidEmail, isValidName } from "@/lib/booking/booking";

/**
 * Keeps keyboard focus clear of the sticky action bar. Browsers treat a control under a sticky bar
 * as already in view, so a focused control the bar covers is scrolled up above it.
 */
export function useFocusClearOfStickyBar(root: RefObject<HTMLElement | null>, bar: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let frame = 0;
    function reveal(event: FocusEvent) {
      const target = event.target;
      // Only the funnel's own controls; anything else on the page keeps the browser's behaviour.
      if (!(target instanceof HTMLElement) || !root.current?.contains(target)) return;
      // After the browser's own focus scroll, lift a control the bar still covers above it.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const element = bar.current;
        if (!element || element.contains(target) || document.activeElement !== target) return;
        const barRect = element.getBoundingClientRect();
        const rect = target.getBoundingClientRect();
        const besideBar = rect.right <= barRect.left || rect.left >= barRect.right;
        if (besideBar) return;
        const underBar = rect.top < barRect.bottom && rect.bottom > barRect.top;
        const belowStuckBar = rect.top >= window.innerHeight && barRect.bottom >= window.innerHeight - 1;
        if (underBar || belowStuckBar) window.scrollBy({ top: rect.bottom - barRect.top + 8, behavior: "instant" });
      });
    }
    document.addEventListener("focusin", reveal);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusin", reveal);
    };
  }, [root, bar]);
}

/** The first contact field that isn't filled in right, or the terms box, by its id. */
export function firstMissing({ name, email, phone, agreed }: { name: string; email: string; phone: string | undefined; agreed: boolean }) {
  if (!isValidName(name)) return "booking-guest-name";
  if (!isValidEmail(email)) return "booking-guest-email";
  if (!phone) return "booking-guest-phone";
  return agreed ? null : TERMS_ID;
}
export const TERMS_ID = "booking-terms-agree";

/** Brings a field to the middle of the screen, clear of the sticky bar, with the keyboard on it. */
export function showField(id: string) {
  const field = document.getElementById(id);
  field?.scrollIntoView({ block: "center", behavior: "instant" });
  field?.focus({ preventScroll: true });
}

/** A message written for guests (already localized), safe to show as is. */
export class GuestFacingError extends Error {}

/** How long a completed booking waits for the pay page before offering its link directly. */
export const PAY_LINK_DELAY_MS = 2500;

export type BookingMetric = "booking_villa_selected" | "booking_dates_ready";

export type GuestRetry = { credential: string; quoted: number; startedAt: number };

export function retryFromHistory(): GuestRetry | null {
  const value = window.history.state?.guestBookingRetry;
  return value && typeof value.credential === "string" && /^[a-zA-Z0-9_-]{43}$/.test(value.credential)
    && Number.isSafeInteger(value.quoted) && Date.now() < value.startedAt + 86_400_000 ? value : null;
}

/** The booking being sent, for the form's other history entry (see `carryRetry`). */
let current: GuestRetry | null = null;
export const currentRetry = () => (current = retryFromHistory());

/** On another entry of the same visit of the form: the booking being sent, or that there is none, goes along. */
export function carryRetry() {
  if (retryFromHistory()?.credential !== current?.credential) rememberRetry(current);
}

function rememberRetry(value: GuestRetry | null) {
  current = value;
  // This history entry survives reload and Back, without attaching the capability to any URL or a new visit.
  window.history.replaceState({ ...window.history.state, guestBookingRetry: value }, "");
}

export function beginGuestRetry(quoted: number) {
  const previous = retryFromHistory();
  if (previous) return previous;
  const retry = { credential: randomSecret(), startedAt: Date.now(), quoted };
  rememberRetry(retry);
  return retry;
}

export function forgetRetry(retry: GuestRetry) {
  if (retryFromHistory()?.credential === retry.credential) rememberRetry(null);
}

export async function restorePaymentLink(convex: ReturnType<typeof useConvex>, locale: string, retry = retryFromHistory()) {
  if (!retry) return null;
  const result = await convex.mutation(api.bookings.bookings.resumeGuestBooking, { credential: retry.credential });
  if (result === "closed") {
    forgetRetry(retry);
    return "closed" as const;
  }
  return result ? { href: paymentHref(result, result.quotedTotal ?? retry.quoted, locale) } : null;
}

export function paymentHref(result: { bookingId: string; accessToken: string }, quote: number, locale: string) {
  const search = new URLSearchParams({ bookingId: result.bookingId, token: result.accessToken, quoted: String(quote) });
  return localizeHref(`/booking/pay?${search}`, locale);
}
