import type { api } from "convex/_generated/api";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { agreedNightsPrice } from "@/components/admin/StayNightPrices";
import { nightsBetween } from "convex/shared/dates";
import type { StayPlace } from "./villas";

/*
 * What a stay that is there already costs once it moves or gets longer, and what Save sends for it. The villa's own price
 * always comes from the server (quoteBookingEdit); here it is only chosen between that one and the one it had.
 */

export type StayDetail = NonNullable<FunctionReturnType<typeof api.bookings.admin.getForAdmin>>;
type EditArgs = FunctionArgs<typeof api.bookings.commands.editBooking.editBooking>;
type Costs = { total: number; currency: string; nights: number; priceOverride?: { total: number; reason: string } | null };

/** The price somebody agreed with the guest, for another number of nights: each night is worth the same. */
export const agreedFor = (total: number, had: number, nights: number) =>
  nights >= had ? total + agreedNightsPrice(total, had, nights - had) : Math.max(0, total - agreedNightsPrice(total, had, had - nights));

/**
 * The old price for the new nights: what was agreed, night by night, else the same total for as many nights. `null` when
 * there is nothing to keep: more or fewer nights at the villa's own price are priced by the server.
 */
export const keptPrice = ({ total, nights: had, priceOverride }: Costs, nights: number) =>
  priceOverride ? agreedFor(priceOverride.total, had, nights) : nights === had ? total : null;

/**
 * What is charged and what Save says about it. `here`: the villa's own price for the new nights. `keep`: the old price goes along.
 * A price that isn't the villa's own needs a reason, so a kept one says where it came from.
 */
export function changedPrice(stay: Costs, { nights, here, keep, from }: { nights: number; here: { total: number; currency: string } | null; keep: boolean; from: string }) {
  const kept = keptPrice(stay, nights);
  if (keep && kept !== null) return {
    total: kept, currency: stay.currency, offers: here !== null && here.total !== kept,
    args: { expectedPrice: { total: kept, currency: stay.currency }, priceOverride: { total: kept, reason: stay.priceOverride?.reason ?? `Same price as before the move from ${from}` } },
  };
  return here && {
    ...here, offers: kept !== null && here.currency === stay.currency && here.total !== kept,
    args: { expectedPrice: { total: here.total, currency: here.currency }, ...(stay.priceOverride ? { priceOverride: null } : {}) },
  };
}

/** Everything about the guest stays as it is stored: only the villa, the days and the price change. */
export const changeArgs = (stay: StayDetail, place: Pick<StayPlace, "villaId" | "from" | "to">, more: Pick<EditArgs, "expectedPrice" | "priceOverride" | "moveGuests" | "notifyGuest" | "undoKey">): EditArgs => ({
  bookingId: stay._id, expectedRevision: stay.revision, propertyId: place.villaId, checkIn: place.from, checkOut: place.to, guests: stay.guests,
  guestName: stay.guestName, guestPhone: stay.guestPhone, guestEmail: stay.guestEmail || undefined, ...more,
});

/** The nights of a dropped or drawn stay. */
export const nightsOf = ({ from, to }: { from: string; to: string }) => nightsBetween(from, to);
