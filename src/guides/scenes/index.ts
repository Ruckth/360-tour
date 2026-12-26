import type { SceneMaker } from "./scene";

/** The sample screens, each loaded only when its guide opens. A guide names one in `scene`. */
export const SCENES: Record<string, () => Promise<SceneMaker>> = {
  "stock-count": () => import("./stock-count").then((m) => m.stockCount),
  "stock-balances": () => import("./stock-balances").then((m) => m.stockBalances),
  "stock-activity": () => import("./stock-activity").then((m) => m.stockActivity),
  "stock-receive-delivery": () => import("./stock-receive-delivery").then((m) => m.receiveDelivery),
  "stock-add-product": () => import("./stock-add-product").then((m) => m.addProduct),
  "stock-valuation": () => import("./stock-valuation").then((m) => m.stockValuation),
  "stock-transfers": () => import("./stock-transfers").then((m) => m.stockTransfers),
};
