import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { ToastAction } from "@/components/ui/toast";

export type GuestAdded = { bookingId: Id<"bookings">; revision: number; name: string };

/** Says a guest was added, with Undo, which leaves only the other site's stay as before. */
export function useGuestAdded(show: (message: string, action?: ToastAction) => void) {
  const undoGuest = useMutation(api.bookings.calendar.siteGuests.undoGuest);
  return ({ bookingId, revision, name }: GuestAdded) => show(`${name} added.`, { label: "Undo", run: () => undoGuest({ bookingId, expectedRevision: revision }) });
}
