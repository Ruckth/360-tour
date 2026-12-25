import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { orderPath, receiptPath } from "@/components/checkout/checkout-source";
import { useNavigationStayed, usePageSearchParams, useRouter } from "@/platform/navigation";
import { errorText } from "@/shared/format/errors";
import { saveReturn } from "./return-link";

export type Target = { orderId: Id<"orders"> } | { appointmentId: Id<"appointments"> } | { bookingId: Id<"bookings"> };

/** Opens the real Checkout with the bill ready (made for a visit or stay as the calendar does), with a way back. */
export function useTakePayment(customerId: Id<"customers">, fail: (message: string) => void) {
  const openOrder = useMutation(api.pos.commands.openOrderForLink.openOrderForLink);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // Asked about something not saved, they stayed: Checkout never opened.
  useNavigationStayed(() => setBusy(false));
  // The visit staff came from: the pay step says it, the Money tab has it in its address.
  const search = usePageSearchParams();
  const shown = search.get("visit") ?? undefined;
  const tab = search.get("tab") === "money" ? "money" as const : undefined;
  async function take(target: Target, visit = shown) {
    setBusy(true);
    try {
      // The server decides whether this customer goes on the bill as its payer.
      const { orderId } = await openOrder({ ...target, customerId });
      saveReturn(customerId, orderId, visit, tab);
      router.push(orderPath(orderId));
    } catch (failure) {
      fail(errorText(failure, "Checkout couldn't open this. Try again."));
      setBusy(false);
    }
  }
  /** The bill's own receipt page, where goods are refunded or returned. */
  function receipt(orderId: Id<"orders">) {
    saveReturn(customerId, orderId, shown, tab);
    router.push(receiptPath(orderId));
  }
  return { take, receipt, busy };
}
