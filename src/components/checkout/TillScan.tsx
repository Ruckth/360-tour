import { useConvex, useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ScanButton } from "@/components/stock/scan/ScanButton";
import { useScanTarget } from "@/components/stock/scan/use-scan-target";
import { containsVoucherCode, maskVoucherCodes } from "convex/shared/voucherCode";
import type { CommerceAccess } from "./types";
import type { Run } from "./useOrderWrites";

export type TillScanProps = {
  branches: CommerceAccess["branches"];
  /** The order's selling branch once it has one, else the screen's working branch. */
  branchId?: Id<"branches">;
  /** Why nothing may be added now (a payment in progress), or null. */
  blocked: () => string | null;
  run: Run;
  onSay: (message: string) => void;
  /** The camera button beside the search; without it, only the hand scanner is heard. */
  camera?: boolean;
};

/**
 * A code scanned on Checkout, outside a field, adds its product. Stock's reader decides what a scan is, and holds back
 * its Enter, so it never presses a button. Put it in every window that should take scans.
 */
export default function TillScan({ branches, branchId, blocked, run, onSay, camera }: TillScanProps) {
  const convex = useConvex();
  const add = useMutation(api.pos.retail.add);
  const shop = (branches.find((branch) => branch.branchId === branchId) ?? (branchId ? undefined : branches[0]))?.branchId;

  function sell(code: string) {
    const why = blocked();
    if (why) return onSay(why);
    void run(async (orderId, payerArgs) => {
      if (!shop) return onSay("Products aren’t sold at this order’s branch.");
      const [item, ...others] = await convex.query(api.pos.retail.scanned, { branchId: shop, code });
      // A gift slip's QR is the voucher's whole code: whoever reads it can spend it, so it is never shown.
      if (!item) return onSay(containsVoucherCode(code) ? "That is a gift voucher. Tap Use a voucher on the bill to enter it." : `No product has the code ${code}.`);
      if (others.length) return onSay(`More than one product has the code ${maskVoucherCodes(code)}. Add it from Products.`);
      if (item.rangedPrice) return onSay(`${item.productName} has a price range. Add it from Products.`);
      // Asked again: the payment may have begun while the product was looked up.
      const now = blocked();
      if (now) return onSay(now);
      return await add({ branchId: shop, orderId, ...payerArgs, variantId: item.variantId, expectedPrice: item.price, quantity: 1, clientKey: crypto.randomUUID() });
    });
  }

  // A code typed into a box belongs to that box.
  const { marker } = useScanTarget({ onScan: (code, { from }) => { if (!from) sell(code); } });
  return <>{marker}{camera ? <ScanButton onCode={sell} /> : null}</>;
}
