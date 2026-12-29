import { lazySheet } from "./lazy-sheet";

/** Return items on a receipt, opened from a visit or from "Refunds to pay". */
export const LazyReturnItems = lazySheet(() => import("@/components/checkout/ReturnItemsFor").then((module) => module.ReturnItemsFor));
