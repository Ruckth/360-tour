import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { errorText } from "@/shared/format/errors";
import type { BookingEditQuoteState } from "./booking-edit-price";

type EditQuoteArgs = {
  bookingId: Id<"bookings">;
  propertySlug: string;
  checkIn: string;
  checkOut: string;
  guests: number;
  clearPriceOverride?: boolean;
  leavingEarly?: boolean;
  revision?: number;
  refreshKey?: string;
};

/** adminBookings.quoteBookingEdit, live. A refusal (e.g. dates the villa can't take) comes back as an error state, not a throw. */
export function useBookingEditQuote(args: EditQuoteArgs | null): BookingEditQuoteState {
  const result = useQueryStatus(api.bookings.admin.quoteBookingEdit, args ?? "skip");
  if (!args) return { status: "idle" };
  if (result.status === "pending") return { status: "loading" };
  if (result.status === "error") return { status: "error", message: errorText(result.error, "Couldn’t price this change.") };
  return { status: "ready", quote: result.data };
}
