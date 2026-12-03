import { quotedTotalFromParam } from "@/lib/booking/coupon";
import { firstParam, type PageSearch } from "@/lib/page-search";

/** Initial `BookingFunnel` selections from `/booking` links (home quick booking, short links, villa pages). */
export function bookingFunnelProps(params: PageSearch) {
  return {
    initialCheckIn: firstParam(params, "checkin"),
    initialCheckOut: firstParam(params, "checkout"),
    initialNights: firstParam(params, "nights"),
    initialGuests: firstParam(params, "guests"),
    initialAdults: firstParam(params, "adults"),
    initialChildren: firstParam(params, "children"),
    initialProperty: firstParam(params, "unit") ?? firstParam(params, "property"),
    // Short links add ?coupon=DCNT-F1-20&mk=f1; `mk` is left in the URL for attribution.
    initialCoupon: firstParam(params, "coupon"),
  };
}

/** Booking id and per-booking access token, accepting both parameter spellings. */
export function bookingAccessParams(params: PageSearch) {
  return {
    bookingId: firstParam(params, "bookingId") ?? firstParam(params, "booking_id") ?? "",
    accessToken: firstParam(params, "token") ?? firstParam(params, "bookingToken") ?? "",
  };
}

export type ServicePaymentReturn = "1" | "deposit" | "balance";

export type PayPageProps =
  | { kind: "proposal"; token: string }
  | { kind: "appointment"; appointmentId: string; accessToken: string; paymentReturn?: ServicePaymentReturn }
  | { kind: "booking"; bookingId: string; accessToken: string; quotedTotal: number | null };

/** `?proposal=` selects proposal payment; `?appointmentId=` selects ranged service payment; otherwise stay payment. */
export function payPageProps(params: PageSearch): PayPageProps {
  const proposal = firstParam(params, "proposal");
  if (proposal !== undefined) return { kind: "proposal", token: proposal };
  const appointmentId = firstParam(params, "appointmentId") ?? firstParam(params, "appointment_id");
  if (appointmentId !== undefined) {
    const paid = firstParam(params, "paid");
    return {
      kind: "appointment",
      appointmentId,
      accessToken: firstParam(params, "token") ?? firstParam(params, "accessToken") ?? "",
      ...(paid === "1" || paid === "deposit" || paid === "balance" ? { paymentReturn: paid } : {}),
    };
  }
  // `quoted` is the total the booking funnel showed, so the pay page can flag a different booked total.
  return { kind: "booking", ...bookingAccessParams(params), quotedTotal: quotedTotalFromParam(firstParam(params, "quoted")) };
}
