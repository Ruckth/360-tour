import { lazy, Suspense } from "react";
import { HowTo } from "@/components/admin/how-to/HowTo";
import CheckoutVouchers from "./CheckoutVouchers";
import type { CommerceAccess, OrderView } from "./types";
import type { Id } from "convex/_generated/dataModel";
import type { Run } from "./useOrderWrites";

const CheckoutPackages = lazy(() => import("./CheckoutPackages"));

/** Checkout's Packages & gifts tab: the packages, then the gift vouchers this person can sell now. */
export default function CheckoutGifts({ canSell, ...sale }: {
  canSell: CommerceAccess["canSell"]; branchId?: Id<"branches">; busy: boolean; run: Run;
  /** The guest on the bill, or the one a new sale starts for. */
  guest: string | null; order: Pick<OrderView["order"], "bookingId"> | null;
}) {
  const packages = canSell.sessionPackages || canSell.mixedPackages;
  return (
    <div className="grid max-w-3xl gap-6 pt-1">
      <div className="flex justify-end empty:hidden"><HowTo page="/admin/checkout" /></div>
      {packages ? <Suspense fallback={null}><CheckoutPackages canSell={canSell} {...sale} /></Suspense> : null}
      {canSell.vouchers ? <CheckoutVouchers branchId={sale.branchId} busy={sale.busy} run={sale.run} /> : null}
    </div>
  );
}
