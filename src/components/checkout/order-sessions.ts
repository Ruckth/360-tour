import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useForReach } from "@/components/admin/customers/use-for-today";
import type { RowSessions } from "./RowSession";
import type { OrderView } from "./types";

/** The open bill's visits a package can pay for, by row. Asked only for a bill with a booked visit; also while selling is off. */
export function useOrderSessions(view: OrderView | null | undefined, branchId?: Id<"branches">) {
  const asks = view?.order.state === "unpaid" && view.lines.some((line) => line.appointmentId && !line.fee);
  const sessions = useQuery(api.pos.packages.sessionsFor, useForReach(asks ? { orderId: view.order._id, ...(branchId ? { branchId } : {}) } : "skip"));
  return (lineId: Id<"orderLines">): RowSessions | undefined => {
    const visit = asks ? sessions?.visits.find((row) => row.lineId === lineId) : undefined;
    return visit && sessions ? { ...visit, block: sessions.block, branchId } : undefined;
  };
}
