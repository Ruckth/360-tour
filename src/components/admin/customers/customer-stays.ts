import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { STATUS_LABELS } from "@/components/admin/labels";

export type StayRow = FunctionReturnType<typeof api.bookings.guestLinks.customerStays>["page"][number];
type StayFields = Pick<StayRow, "checkIn" | "checkOut" | "status" | "stayStatus">;

/** Booking detail in Hotel: the stay's own page, by its opaque id. */
export const bookingPath = (bookingId: string) => `/admin/hotel?booking=${encodeURIComponent(bookingId)}`;

/**
 * Current, upcoming or past on the resort day `today`. A recorded check-in is current until a
 * check-out is recorded; without one, the booked dates decide (a cancelled stay is never current).
 */
export function stayTiming(stay: StayFields, today: string): "current" | "upcoming" | "past" {
  if (stay.stayStatus === "checked_in") return "current";
  if (stay.stayStatus === "checked_out") return "past";
  if (stay.checkIn > today) return "upcoming";
  return stay.checkOut > today && stay.status !== "cancelled" ? "current" : "past";
}

/** "Confirmed · Checked in": the booking status, then what attendance staff recorded. */
export function stayStatusText(stay: Pick<StayRow, "status" | "stayStatus">) {
  const status = (STATUS_LABELS.hotelBooking as Record<string, string>)[stay.status] ?? stay.status;
  const attendance = stay.stayStatus === "checked_in" ? "Checked in" : stay.stayStatus === "checked_out" ? "Checked out" : null;
  return attendance ? `${status} · ${attendance}` : status;
}

export function linkSourceText(link: StayRow["link"]) {
  if (!link) return "Linked";
  return link.source === "auto" ? "Linked from matching contact" : "Linked by staff";
}
