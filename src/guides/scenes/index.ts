import type { SceneMaker } from "./scene";

/** The message files a screen reads its words from (messages/<name>/en.json and th.json). Screens with fixed English need none. */
type TextFile = "commerce";
type Entry = { texts: readonly TextFile[]; load: () => Promise<SceneMaker> };
const stock = (load: Entry["load"]): Entry => ({ texts: ["commerce"], load });

/** The sample screens, each loaded only when its guide opens. A guide names one in `scene`; its file has the same name. */
export const SCENES: Record<string, Entry> = {
  "stock-count": stock(() => import("./stock-count").then((m) => m.stockCount)),
  "stock-balances": stock(() => import("./stock-balances").then((m) => m.stockBalances)),
  "stock-activity": stock(() => import("./stock-activity").then((m) => m.stockActivity)),
  "stock-receive-delivery": stock(() => import("./stock-receive-delivery").then((m) => m.receiveDelivery)),
  "stock-add-product": stock(() => import("./stock-add-product").then((m) => m.addProduct)),
  "stock-valuation": stock(() => import("./stock-valuation").then((m) => m.stockValuation)),
  "stock-transfers": stock(() => import("./stock-transfers").then((m) => m.stockTransfers)),
  "marketing-coupons": { texts: [], load: () => import("./marketing-coupons").then((m) => m.marketingCoupons) },
  "marketing-links": { texts: [], load: () => import("./marketing-links").then((m) => m.marketingLinks) },
  "marketing-campaigns": { texts: [], load: () => import("./marketing-campaigns").then((m) => m.marketingCampaigns) },
  "settings-team": { texts: [], load: () => import("./settings-team").then((m) => m.settingsTeam) },
  "staff-roster": { texts: [], load: () => import("./staff-roster").then((m) => m.staffRoster) },
  "staff-time-off": { texts: [], load: () => import("./staff-time-off").then((m) => m.staffTimeOff) },
  "settings-business": { texts: [], load: () => import("./settings-business").then((m) => m.settingsBusiness) },
  "checkout-package": { texts: ["commerce"], load: () => import("./checkout-package").then((m) => m.checkoutPackage) },
  "checkout-voucher": { texts: ["commerce"], load: () => import("./checkout-voucher").then((m) => m.checkoutVoucher) },
};
