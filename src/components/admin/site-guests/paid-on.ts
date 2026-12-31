import { bookedThroughName } from "convex/shared/bookedThrough";

/** "Paid on Airbnb": the villa of another site's guest is paid there. Nothing for any other stay. */
export const paidOnText = (booking: { paidOn?: string }) => booking.paidOn ? `Paid on ${bookedThroughName(booking.paidOn)}` : null;
