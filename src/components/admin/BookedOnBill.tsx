import { resortDateLabel, resortTodayIso } from "convex/shared/time";
import { formatMoney } from "@/shared/format";

type Booked = { serviceName: string; start: number; due: number };

/** Beside Take payment: what of its amount is for visits still booked that the bill has or gets. Nothing without one. */
export function BookedOnBill({ visits, currency }: { visits: readonly Booked[]; currency: string }) {
  if (!visits.length) return null;
  const names = visits.map((visit) => `${visit.serviceName} ${resortDateLabel(resortTodayIso(visit.start), { year: false })}`).join(", ");
  return <p className="text-xs text-pretty text-muted-foreground wrap-anywhere">{formatMoney(visits.reduce((sum, visit) => sum + visit.due, 0), currency)} of it: {names}, still booked.</p>;
}
