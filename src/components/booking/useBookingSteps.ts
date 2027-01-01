import { useCallback, useEffect, useRef, useState } from "react";
import { randomSecret } from "convex/shared/displayTokens";
import { carryRetry, currentRetry } from "@/components/booking/booking-funnel-helpers";
import type { BookingStep } from "@/lib/booking/booking";
import { goBack, useRouter } from "@/platform/navigation";

/** Kept in `history.state`: which visit of the form an entry belongs to, and the step it shows. */
type Entry = { visit: string; step: BookingStep };
export const bookingEntry = () => (window.history.state as { guestBookingStep?: Entry } | null)?.guestBookingStep;
const markEntry = (guestBookingStep: Entry) => window.history.replaceState({ ...window.history.state, guestBookingStep }, "");

/**
 * The step of the booking form, with the details on a history entry above the stay: Back goes to the
 * stay, and a refresh stays where it was. The booking being sent (`guestBookingRetry`) follows the guest
 * over both entries, so an unclear answer is asked about again and never booked twice.
 * `locked`: the booking is being written, so Back returns to the details.
 */
export function useBookingSteps(locked: boolean) {
  const router = useRouter();
  const [visit] = useState(() => bookingEntry()?.visit ?? randomSecret());
  const [step, setStep] = useState<BookingStep>(() => bookingEntry()?.step ?? "select");
  const isLocked = useRef(locked);
  useEffect(() => { isLocked.current = locked; }, [locked]);

  useEffect(() => {
    // Also after a refresh in the middle of a booking being sent.
    currentRetry();
    function moved() {
      const here = bookingEntry();
      // Another page, or another visit of this one: not these steps.
      if (here?.visit !== visit) return;
      carryRetry();
      if (isLocked.current && here.step === "select") window.history.forward();
      else setStep(here.step);
    }
    window.addEventListener("popstate", moved);
    return () => window.removeEventListener("popstate", moved);
  }, [visit]);

  /** Marks this entry as the visit's, so a refresh finds what was kept for it. */
  const keepVisit = useCallback(() => {
    if (bookingEntry()?.visit !== visit) markEntry({ visit, step: "select" });
  }, [visit]);

  function goTo(next: BookingStep) {
    setStep(next);
    const here = bookingEntry()?.step;
    if (next === here) return;
    if (next === "select") {
      if (here) goBack();
      return;
    }
    keepVisit();
    router.pushStep({ guestBookingStep: { visit, step: next }, guestBookingRetry: currentRetry() });
  }

  /** `setStep`: shows an earlier step because an answer is no longer valid, without a move in history. */
  return { step, visit, goTo, setStep, keepVisit };
}
