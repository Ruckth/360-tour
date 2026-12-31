import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useResortBusinessDate } from "@/shared/format/dates";

const APPS = { email: "email", whatsapp: "WhatsApp", line: "LINE" } as const;

/**
 * How the "send the guest a booking payment message" box starts while booking messages are on, and the app it would
 * go by. Off, unknown and not loaded yet all read as before: unticked. A payment never waits for this.
 */
export function useBookingMessage(bookingIds: readonly string[]) {
  const today = useResortBusinessDate();
  const read = useQueryStatus(api.notifications.admin.tillPaymentChoice,
    bookingIds.length ? { bookingIds: bookingIds as Id<"bookings">[], today } : "skip");
  const choice = bookingIds.length ? read.data : null;
  const app = choice?.apps?.[0];
  return { on: choice?.on ?? false, app: app ? APPS[app] : null };
}
