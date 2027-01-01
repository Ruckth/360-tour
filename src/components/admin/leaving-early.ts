import { addDaysIso } from "@/lib/booking/dates";

/** The first day a stay under way can end on: today, but never without a night. */
export const earliestCheckOut = (stay: { checkIn: string }, today: string) => {
  const oneNight = addDaysIso(stay.checkIn, 1);
  return oneNight > today ? oneNight : today;
};
/** A guest in the villa with nights left that can be given up. */
export const canLeaveEarly = (stay: { status: string; stayStatus?: string; checkIn: string; checkOut: string }, today: string) =>
  stay.status !== "cancelled" && stay.stayStatus === "checked_in" && stay.checkOut > earliestCheckOut(stay, today);
