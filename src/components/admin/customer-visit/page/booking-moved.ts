import { createContext, useContext } from "react";
import { refusalData } from "@/shared/format/errors";

/**
 * The page sends the day and service it showed with every write (`visit.booking`). It keeps the ones it
 * opened with, so a booking moved under someone's hand is refused once. The refusal says so and carries
 * what it is now: tell it here, and the next save goes through.
 */
export const BookingMovedContext = createContext<(booking: string) => void>(() => {});

/** Give every failed write on a visit to this. */
export function useBookingMoved() {
  const accept = useContext(BookingMovedContext);
  return (failure: unknown) => {
    const booking = movedTo(failure);
    if (booking !== undefined) accept(booking);
  };
}

/** What a refused write says the booking is now; undefined for any other failure. */
export function movedTo(failure: unknown) {
  const data = refusalData(failure);
  return data?.code === "visit_moved" && typeof data.booking === "string" ? data.booking : undefined;
}

/** What an entry says of the visit it is made on; nothing when it isn't for one (an empty key). */
export const onVisit = ({ key, booking }: { key: string; booking: string }) => key ? { visit: key, booking } : {};
