import { unpaidStaySpa } from "convex/shared/stayMoney";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useRouter } from "@/platform/navigation";
import { useCallback } from "react";
import { orderPath } from "@/components/checkout/checkout-source";

type Appointment = FunctionReturnType<typeof api.bookings.admin.stayAppointments>["appointments"][number];
type StayRef = { _id: Id<"bookings">; currency: string };

export type StaySpa = {
  /** Unpaid, chargeable appointments booked on this stay, earliest first. */
  appointments: Appointment[];
  total: number;
  /** False when the bounded stay read found more appointments than it can display. */
  complete: boolean;
};

/** undefined while loading, or with no stay. */
export function useStaySpa(stay: StayRef | null | undefined): StaySpa | undefined {
  const result = useQuery(api.bookings.admin.stayAppointments, stay ? { bookingId: stay._id } : "skip");
  if (!stay || !result) return undefined;
  const { unpaid, total } = unpaidStaySpa(result.appointments, stay.currency);
  return { appointments: unpaid, total, complete: result.complete };
}

/**
 * One transaction opens the stay's order and attaches its appointments before navigation. It goes to
 * checkout like any navigation: unsaved work there asks first (a caller that asked already resets it).
 */
export function useStayCheckout() {
  const openStayCheckout = useMutation(api.pos.commands.openStayCheckout.openStayCheckout);
  const router = useRouter();
  return useCallback(
    async (bookingId: Id<"bookings">, beforeCheckout?: (orderId: Id<"orders">) => void, customerId?: Id<"customers">): Promise<string[]> => {
      // Once staff have moved to another page, a late order doesn't pull them to checkout.
      const from = router.latestLocation().pathname;
      const { orderId, skipped } = await openStayCheckout({ bookingId, ...(customerId ? { customerId } : {}) });
      // Paid/cancelled appointments and rows already on this order need no action from staff.
      const problems = skipped.filter(({ reason }) => !/already on this order|nothing left to pay/i.test(reason)).map(({ reason }) => reason);
      if (problems.length === 0) {
        beforeCheckout?.(orderId);
        router.push(orderPath(orderId), { onlyWhileOn: from });
      }
      return problems;
    },
    [openStayCheckout, router],
  );
}
