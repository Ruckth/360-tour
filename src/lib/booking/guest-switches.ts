"use client";

import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";

/**
 * Whether guests are offered "Remember me on this device" (Settings › Guest payments,
 * `rememberGuestDetails`). False until the switch answers, so nothing is shown or prefilled before
 * then. The booking form's tick and the privacy page's section both follow this one switch.
 */
export function useRememberMeOffered() {
  return useQuery(api.settings.guestPayments.publicSwitches, {})?.rememberGuestDetails === true;
}
