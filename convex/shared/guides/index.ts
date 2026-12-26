import { stockAddProduct } from "./stockAddProduct";
import { stockCount } from "./stockCount";
import { stockReceiveDelivery } from "./stockReceiveDelivery";
import { stockSendTransfer } from "./stockSendTransfer";
import { stockSetCost } from "./stockSetCost";
import { stockTraceChange } from "./stockTraceChange";
import { stockWriteOff } from "./stockWriteOff";
import type { Guide } from "./types";

/** Every guide, in the order the How-to list shows them. Adding one: ARCHITECTURE.md, "How-to guides". */
export const GUIDES = {
  "stock.write_off": stockWriteOff,
  "stock.count": stockCount,
  "stock.trace_change": stockTraceChange,
  "stock.set_cost": stockSetCost,
  "stock.add_product": stockAddProduct,
  "stock.receive_delivery": stockReceiveDelivery,
  "stock.send_transfer": stockSendTransfer,
} as const satisfies Record<string, Guide>;
export type GuideId = keyof typeof GUIDES;

/** A guide by the ID in a link or a saved message, which may be one that has been removed. */
export const guideById = (id: string): Guide | undefined => Object.values<Guide>(GUIDES).find((guide) => guide.id === id);
