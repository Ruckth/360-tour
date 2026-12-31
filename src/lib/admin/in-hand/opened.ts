import type { Doc } from "convex/_generated/dataModel";
import { appointmentMoney } from "convex/shared/appointmentMoney";
import { payPlanToShow } from "convex/shared/payPlan";
import { needsServiceDeposit } from "convex/shared/serviceRange";
import { visitReceived } from "convex/shared/serviceAddOns";
import { resortTodayIso } from "convex/shared/time";
import { formatMoney } from "@/shared/format";

/*
 * A booking that was tapped: what comes next for it, and what is said about the money. No screen here.
 */

type Appointment = Doc<"appointments">;
type Moves = "arrived" | "in_service" | "completed";
/** What the one filled button does. `page`: only the full page does it. `back`: money or a session to give back. */
export type NextStep = { label: string } & ({ kind: "status"; to: Moves } | { kind: "pay" | "page" | "back" | "again" });

const FORWARD: Partial<Record<Appointment["status"], { to: Moves; label: string }>> = {
  booked: { to: "arrived", label: "Mark arrived" },
  arrived: { to: "in_service", label: "Start service" },
  in_service: { to: "completed", label: "Complete" },
};
/** Said after it, with the guest's name before it. */
export const DONE: Record<Moves | "no_show", string> = { arrived: "has arrived", in_service: "has started", completed: "is done", no_show: "didn’t come" };

export const isOver = ({ status }: Pick<Appointment, "status">) => status === "cancelled" || status === "no_show";
/** Whether it can go to another time or therapist from the calendar. An old one is put right on the full page. */
export const canMove = (one: Pick<Appointment, "status" | "start">, now: number) => (one.status === "booked" || one.status === "arrived") && resortTodayIso(one.start) >= resortTodayIso(now);
export const canCancel = ({ status }: Pick<Appointment, "status">) => status === "booked" || status === "arrived";
/** Money or a session that is still with the resort. */
export const holdsMoney = (one: Appointment) => one.coverage !== undefined || visitReceived(one).net > 0;

export function nextStep(one: Appointment, now: number): NextStep | null {
  const { owed, net, pendingFinalPrice } = appointmentMoney(one), money = (amount: number) => formatMoney(amount, one.currency);
  if (isOver(one)) return one.coverage ? { kind: "back", label: "Give the session back" } : net > 0 ? { kind: "back", label: `Give back ${money(net)}` } : { kind: "again", label: "Book again" };
  if (one.status === "completed") {
    if (one.paymentStatus !== "unpaid") return null;
    if (one.rangeOffer && pendingFinalPrice) return { kind: "page", label: "Set the final price" };
    // What goes on the villa's bill is paid there.
    if (owed <= 0 || one.payPlan === "villa_bill") return null;
    return { kind: one.rangeOffer ? "page" : "pay", label: `Take payment ${money(owed)}` };
  }
  // Nobody arrives today for tomorrow.
  if (resortTodayIso(one.start) > resortTodayIso(now)) return null;
  if (needsServiceDeposit(one)) return { kind: "page", label: "Take the deposit" };
  return { kind: "status", ...FORWARD[one.status]! };
}

/** "฿1,200 to pay · On the villa bill". */
export function moneyWords(one: Appointment): string {
  const { owed, depositDue, pendingFinalPrice } = appointmentMoney(one), { net } = visitReceived(one), money = (amount: number) => formatMoney(amount, one.currency);
  if (isOver(one)) return one.coverage ? "Paid with a session" : net > 0 ? `${money(net)} was paid` : "";
  if (one.coverage) return "Paid with a session";
  if (one.paymentStatus !== "unpaid") return one.paymentStatus === "paid" ? "Paid" : "Refunded";
  const plan = payPlanToShow(one);
  if (depositDue > 0) return [`Deposit ${money(depositDue)} to pay`, plan].filter(Boolean).join(" · ");
  if (one.rangeOffer && pendingFinalPrice) return "Final price not set";
  return [owed > 0 ? `${money(owed)} to pay` : "", plan].filter(Boolean).join(" · ");
}
