"use client";

import { useQueries, type RequestForQueries } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useMemo } from "react";
import { canOpenCustomers } from "../admin-access";
import { useStaffAccess } from "../staff-access";

/** The server's limit on one Today links request. */
const MAX_IDS = 200;
type Links = FunctionReturnType<typeof api.bookings.guestLinks.todayCustomerLinks>;

/**
 * Booking id → linked guest profile, for company-wide staff (others get an empty map and no read).
 * A failed read only hides the "View customer" links; the board itself keeps working.
 */
export function useGuestProfiles(bookingIds: readonly Id<"bookings">[] | undefined): Map<string, Id<"customers">> {
  const allowed = canOpenCustomers(useStaffAccess());
  const key = allowed && bookingIds?.length ? bookingIds.slice(0, MAX_IDS).join(",") : "";
  const requests = useMemo(() => {
    const all: RequestForQueries = {};
    if (key) all.links = { query: api.bookings.guestLinks.todayCustomerLinks, args: { bookingIds: key.split(",") } };
    return all;
  }, [key]);
  const { links } = useQueries(requests) as { links?: Links | Error };
  return useMemo(() => new Map(Array.isArray(links) ? links.map(link => [link.bookingId as string, link.customerId]) : []), [links]);
}
