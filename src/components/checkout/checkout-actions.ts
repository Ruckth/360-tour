import { useConvex, useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import { useCallback, useMemo } from "react";
import { createCouponRefusalReporter } from "@/lib/booking/coupon-refusals";
import type { CheckoutActions, OrderId } from "./types";
import { withSwapOwner } from "./pay-desk-backend";
import { useTimedActions } from "./timing-gate";

/**
 * The checkout's writes: Convex mutations from convex/pos/ and convex/pos/customers.ts. Edits to an
 * open order carry the till that owns its payment swap (withSwapOwner). Timed under ?timing=1.
 */
export function useCheckoutActions(): CheckoutActions {
  const discardOrder = useMutation(api.pos.commands.discardOrder.discardOrder);
  const restoreOrder = useMutation(api.pos.commands.restoreOrder.restoreOrder);
  const addAppointmentFee = useMutation(api.pos.commands.addAppointmentFee.addAppointmentFee);
  const openOrderFor = useMutation(api.pos.commands.openOrderForLink.openOrderForLink);
  const addItem = useMutation(api.pos.commands.addItem.addItem);
  const attach = useMutation(api.pos.commands.attach.attach);
  const updateLine = useMutation(api.pos.commands.updateLine.updateLine);
  const overrideLinePrice = useMutation(api.pos.commands.overrideLinePrice.overrideLinePrice);
  const removeLine = useMutation(api.pos.commands.removeLine.removeLine);
  const updateSourceLine = useMutation(api.pos.commands.updateSourceLine.updateSourceLine);
  const linkCustomer = useMutation(api.pos.commands.linkCustomer.linkCustomer);
  const unlinkCustomer = useMutation(api.pos.commands.unlinkCustomer.unlinkCustomer);
  const linkTripStay = useMutation(api.pos.commands.linkTripStay.linkTripStay);
  const clearOrder = useMutation(api.pos.commands.clearOrder.clearOrder);
  const settleOrder = useMutation(api.pos.commands.settleOrder.settleOrder);
  const amendOrderPayment = useMutation(api.pos.commands.amendOrderPayment.amendOrderPayment);
  const voidUnreceivedOrder = useMutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder);
  const linkPaidLine = useMutation(api.pos.commands.linkPaidLine.linkPaidLine);
  const unlinkPaidLine = useMutation(api.pos.commands.unlinkPaidLine.unlinkPaidLine);
  const refundLine = useMutation(api.pos.commands.refundLine.refundLine);
  const voidOrder = useMutation(api.pos.commands.voidOrder.voidOrder);
  const applyOrderCoupon = useMutation(api.pos.commands.applyOrderCoupon.applyOrderCoupon);
  const removeOrderCoupon = useMutation(api.pos.commands.removeOrderCoupon.removeOrderCoupon);
  const recheckOrderCoupon = useMutation(api.pos.commands.recheckOrderCoupon.recheckOrderCoupon);
  const createOrder = useMutation(api.pos.commands.createOrder.createOrder);
  const createCustomer = useMutation(api.pos.customers.createCustomer);
  const updateCustomer = useMutation(api.pos.customers.updateCustomer);
  const setCustomerArchived = useMutation(api.pos.customers.setCustomerArchived);
  const mergeCustomers = useMutation(api.pos.customers.mergeCustomers);
  const resumeCustomerMerge = useMutation(api.pos.customers.resumeCustomerMerge);
  const createApproval = useMutation(api.pos.staffApprovals.create);
  const approveApproval = useMutation(api.pos.staffApprovals.approve);
  const rejectApproval = useMutation(api.pos.staffApprovals.reject);
  const cancelApproval = useMutation(api.pos.staffApprovals.cancel);
  const actions = useMemo(
    (): CheckoutActions => ({
      discardOrder, restoreOrder, openOrderFor, clearOrder, settleOrder, amendOrderPayment, voidUnreceivedOrder, voidOrder,
      linkPaidLine, unlinkPaidLine, refundLine, createOrder, createCustomer, updateCustomer, setCustomerArchived, mergeCustomers, resumeCustomerMerge,
      createApproval, approveApproval, rejectApproval, cancelApproval,
      addAppointmentFee: withSwapOwner(addAppointmentFee), addItem: withSwapOwner(addItem), attach: withSwapOwner(attach),
      updateLine: withSwapOwner(updateLine), overrideLinePrice: withSwapOwner(overrideLinePrice), removeLine: withSwapOwner(removeLine),
      updateSourceLine: withSwapOwner(updateSourceLine), linkCustomer: withSwapOwner(linkCustomer), unlinkCustomer: withSwapOwner(unlinkCustomer), linkTripStay: withSwapOwner(linkTripStay),
      applyOrderCoupon: withSwapOwner(applyOrderCoupon), removeOrderCoupon: withSwapOwner(removeOrderCoupon), recheckOrderCoupon: withSwapOwner(recheckOrderCoupon),
    }),
    [discardOrder, restoreOrder, addAppointmentFee, openOrderFor, addItem, attach, updateLine, overrideLinePrice, removeLine, updateSourceLine, linkCustomer, unlinkCustomer, linkTripStay,
      clearOrder, settleOrder, amendOrderPayment, voidUnreceivedOrder, linkPaidLine, unlinkPaidLine, refundLine, voidOrder, applyOrderCoupon, removeOrderCoupon, recheckOrderCoupon,
      createOrder, createCustomer, updateCustomer, setCustomerArchived, mergeCustomers, resumeCustomerMerge, createApproval, approveApproval, rejectApproval, cancelApproval],
  );
  return useTimedActions(actions);
}

// One reporter per Convex client, so per page load: the coupon and payment panels report each code and problem once.
const reporters = new WeakMap<object, ReturnType<typeof createCouponRefusalReporter>>();

/** Reports a coupon the server refused on this order (marketing.report.noteCouponRefusal); best effort. */
export function useOrderCouponRefusal(orderId: OrderId) {
  const convex = useConvex();
  return useCallback((code: string, problem: unknown) => {
    let report = reporters.get(convex);
    if (!report) reporters.set(convex, (report = createCouponRefusalReporter((note) => convex.mutation(api.marketing.report.noteCouponRefusal, note))));
    report(orderId, code, problem, "pos");
  }, [convex, orderId]);
}
