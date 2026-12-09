"use client";

import { useEffect } from "react";
import { useQueries, type RequestForQueries } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { forgetGuest } from "@/lib/booking/guest-memory";

type GuestSwitches = FunctionReturnType<typeof api.settings.guestPayments.publicSwitches>;

/**
 * Module-level on purpose: `useQueries` re-subscribes whenever its request object changes, so a new
 * object each render loops until React stops it ("Too many re-renders").
 */
const SWITCHES = { switches: { query: api.settings.guestPayments.publicSwitches, args: {} } } satisfies RequestForQueries;

export type PublicPayMethod = GuestSwitches["paymentMethods"][number];

const EMPTY_METHODS: readonly PublicPayMethod[] = [];

/**
 * The guest-side switches (Settings › Guest payments, `publicSwitches`), or undefined until they
 * answer. A failed read also counts as unanswered (`useQueries` returns the error rather than
 * throwing), so it never breaks the page and nothing acts on it.
 */
export function useGuestSwitches(): GuestSwitches | undefined {
  const answer: GuestSwitches | Error | undefined = useQueries(SWITCHES).switches;
  return answer instanceof Error ? undefined : answer;
}

/** Public ways to pay that are currently switched on and ready; empty while loading or on error. */
export function usePublicPaymentMethods(): readonly PublicPayMethod[] {
  return useGuestSwitches()?.paymentMethods ?? EMPTY_METHODS;
}

/**
 * Whether guests are offered "Remember me on this device" (`rememberGuestDetails`). False until the
 * switch answers, so nothing is shown or prefilled before then. The booking form's tick and the
 * privacy page's section both follow this one switch. Once the switch really answers off (not while
 * loading, not on a failed read), details an earlier "on" period left on this device are removed,
 * because the form no longer offers Forget me and the privacy page no longer describes them.
 */
export function useRememberMeOffered() {
  const remember = useGuestSwitches()?.rememberGuestDetails;
  const answeredOff = remember === false;
  useEffect(() => {
    if (answeredOff) forgetGuest();
  }, [answeredOff]);
  return remember === true;
}
