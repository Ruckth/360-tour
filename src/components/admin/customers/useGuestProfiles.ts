import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { Tier } from "convex/shared/customerValue";
import { useMemo } from "react";
import { canOpenCustomers } from "../admin-access";
import { useStaffAccess } from "../staff-access";
import { useKeptQueryStatus } from "@/shared/convex/kept-queries";

/** The server's limit on one Today links request. */
const MAX_IDS = 200;

type GuestProfile = { customerId: Id<"customers">; tier: Tier };

/**
 * Booking id → linked guest profile and its earned tier, for company-wide staff (others get an
 * empty map and no read). A failed read only hides the "View customer" links; the board keeps working.
 */
export function useGuestProfiles(bookingIds: readonly Id<"bookings">[] | undefined): Map<string, GuestProfile> {
  const allowed = canOpenCustomers(useStaffAccess());
  // Args are compared by value, so a fresh slice each render keeps the same subscription.
  const ids = allowed ? bookingIds?.slice(0, MAX_IDS) : undefined;
  const { data: links } = useKeptQueryStatus(api.bookings.guestLinks.todayCustomerLinks, ids?.length ? { bookingIds: ids } : "skip");
  return useMemo(() => new Map((links ?? []).map(link => [link.bookingId as string, { customerId: link.customerId, tier: link.tier }])), [links]);
}

/**
 * useGuestProfiles for arrivals of Today, asked for the days instead of the stays: beside the list of stays, not after it. A
 * stay it does not cover (one still coming from an earlier day) is asked about by its id.
 */
export function useArrivalProfiles(bookingIds: readonly Id<"bookings">[], from: string, to: string): Map<string, GuestProfile> {
  const allowed = canOpenCustomers(useStaffAccess());
  const { data: arrivals, status } = useKeptQueryStatus(api.bookings.guestLinks.arrivalCustomers, allowed ? { from, to } : "skip");
  const others = useGuestProfiles(status === "pending" ? undefined : bookingIds.filter((id) => !arrivals?.some((row) => row.bookingId === id)));
  return useMemo(() => new Map([...others, ...(arrivals ?? []).flatMap(({ bookingId, customerId, tier }) => customerId && tier ? [[bookingId as string, { customerId, tier }] as const] : [])]), [arrivals, others]);
}
