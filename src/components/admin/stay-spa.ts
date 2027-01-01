import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useRouter } from "@/platform/navigation";
import { useCallback } from "react";
import { orderPath } from "@/components/checkout/checkout-source";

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
      // Appointments paid, cancelled or paid elsewhere, and rows already on this order, need no action from staff. Of those
      // for another day, one that is on this order is said beside the button already, with its amount (BookedOnBill).
      const problems = skipped.filter(({ reason }) => !/already on this order|nothing left to pay|booked for another day|paid on the appointment|another customer's bill/i.test(reason)).map(({ reason }) => reason);
      if (problems.length === 0) {
        beforeCheckout?.(orderId);
        router.push(orderPath(orderId), { onlyWhileOn: from });
      }
      return problems;
    },
    [openStayCheckout, router],
  );
}
