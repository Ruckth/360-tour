import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { Tier } from "convex/shared/customerValue";
import { useMemo } from "react";
import { canOpenCustomers } from "../admin-access";
import { useStaffAccess } from "../staff-access";
import { useKeptQueryStatus } from "@/shared/convex/kept-queries";

/** The server's limit on one Today links request. */
const MAX_IDS = 200;

/**
 * Booking id → linked guest profile and its earned tier, for company-wide staff (others get an
 * empty map and no read). A failed read only hides the "View customer" links; the board keeps working.
 */
export function useGuestProfiles(bookingIds: readonly Id<"bookings">[] | undefined): Map<string, { customerId: Id<"customers">; tier: Tier }> {
  const allowed = canOpenCustomers(useStaffAccess());
  // Args are compared by value, so a fresh slice each render keeps the same subscription.
  const ids = allowed ? bookingIds?.slice(0, MAX_IDS) : undefined;
  const { data: links } = useKeptQueryStatus(api.bookings.guestLinks.todayCustomerLinks, ids?.length ? { bookingIds: ids } : "skip");
  return useMemo(() => new Map((links ?? []).map(link => [link.bookingId as string, { customerId: link.customerId, tier: link.tier }])), [links]);
}
