import { useHydrated } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import type { GuestPolicy } from "convex/shared/guestPolicy";
import type { GuestSwitches } from "convex/shared/siteSettings";

export type GuestFacts = GuestSwitches & { policy: GuestPolicy };
type PublicProfile = Pick<FunctionReturnType<typeof api.settings.settings.publicProfile>, "guestPolicy" | "siteMode" | "allInRates">;

/** The guest facts in a public settings profile. */
export function guestFactsFrom(profile: PublicProfile): GuestFacts {
  return { policy: profile.guestPolicy, siteMode: profile.siteMode, allInRates: profile.allInRates };
}

/**
 * The live guest facts from Settings: the policy (times, cancellation text, hold minutes;
 * shared/guestPolicy) and the guest switches (site mode, all-in rates). Until the subscription
 * loads (during server rendering and while the page hydrates) it returns `initial`, the facts a route
 * loader read for the first HTML; without those it is undefined and callers make no claims that
 * depend on them.
 */
export function useGuestFacts(initial?: GuestFacts | null): GuestFacts | undefined {
  const profile = useQuery(api.settings.settings.publicProfile, {});
  // Another part of the page may have subscribed already, so the answer can be there during hydration.
  const hydrated = useHydrated();
  return hydrated && profile ? guestFactsFrom(profile) : initial ?? undefined;
}
