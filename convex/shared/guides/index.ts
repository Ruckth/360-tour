import { checkoutSellPackage } from "./checkoutSellPackage";
import { checkoutSellVoucher } from "./checkoutSellVoucher";
import { marketingCoupon } from "./marketingCoupon";
import { marketingLink } from "./marketingLink";
import { marketingSpend } from "./marketingSpend";
import { rosterChange } from "./rosterChange";
import { rosterTimeOff } from "./rosterTimeOff";
import { settingsPhone } from "./settingsPhone";
import type { GuideId } from "./list";
import { stockAddProduct } from "./stockAddProduct";
import { stockCount } from "./stockCount";
import { stockReceiveDelivery } from "./stockReceiveDelivery";
import { stockSendTransfer } from "./stockSendTransfer";
import { stockSetCost } from "./stockSetCost";
import { stockTraceChange } from "./stockTraceChange";
import { stockWriteOff } from "./stockWriteOff";
import { teamInvite } from "./teamInvite";
import type { Guide } from "./types";

/** Every guide's script, in the order of ./list.ts. Adding one: ARCHITECTURE.md, "How-to guides". */
export const GUIDES = {
  "stock.write_off": stockWriteOff,
  "stock.count": stockCount,
  "stock.trace_change": stockTraceChange,
  "stock.set_cost": stockSetCost,
  "stock.add_product": stockAddProduct,
  "stock.receive_delivery": stockReceiveDelivery,
  "stock.send_transfer": stockSendTransfer,
  "marketing.coupon": marketingCoupon,
  "marketing.link": marketingLink,
  "marketing.spend": marketingSpend,
  "team.invite": teamInvite,
  "roster.change": rosterChange,
  "roster.time_off": rosterTimeOff,
  "settings.phone": settingsPhone,
  "checkout.sell_voucher": checkoutSellVoucher,
  "checkout.sell_package": checkoutSellPackage,
} as const satisfies Record<GuideId, Guide>;
export type { GuideId };

/** A guide by the ID in a link or a saved message, which may be one that has been removed. */
export const guideById = (id: string): Guide | undefined => Object.values<Guide>(GUIDES).find((guide) => guide.id === id);
