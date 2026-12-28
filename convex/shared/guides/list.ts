import type { StaffPageHref } from "../staffPages";
import type { Say } from "./types";

/**
 * Which guides there are, and the page each is done on (shared/staffPages). A page asks this for its How to button, so
 * it stays small: a guide's steps are in its own file and arrive when somebody presses the button. The order is the
 * How-to list's.
 */
export const GUIDE_LIST = {
  "stock.write_off": { page: "/admin/stock/balances", title: { en: "Take broken or lost items out of stock", th: "ตัดของเสียหรือของหายออกจากสต็อก" } },
  "stock.count": { page: "/admin/stock/counts", title: { en: "Count stock", th: "นับสต็อก" } },
  "stock.trace_change": { page: "/admin/stock/activity", title: { en: "Find out why a number changed", th: "ดูว่าทำไมยอดสต็อกเปลี่ยน" } },
  "stock.set_cost": { page: "/admin/stock/valuation", title: { en: "Give an item its cost", th: "ใส่ต้นทุนสินค้า" } },
  "stock.add_product": { page: "/admin/stock/products", title: { en: "Add a product", th: "เพิ่มสินค้าใหม่" } },
  "stock.receive_delivery": { page: "/admin/stock/purchasing", title: { en: "Receive a delivery", th: "รับของเข้าสต็อก" } },
  "stock.send_transfer": { page: "/admin/stock/expansion", title: { en: "Send stock to another branch", th: "โอนสต็อกไปสาขาอื่น" } },
  "marketing.coupon": { page: "/admin/marketing/coupons", title: { en: "Make a coupon", th: "สร้างคูปองส่วนลด" } },
  "marketing.link": { page: "/admin/marketing/links", title: { en: "Make a tracking link", th: "สร้างลิงก์ติดตาม" } },
  "marketing.spend": { page: "/admin/marketing/campaigns", title: { en: "Record ad spend", th: "บันทึกค่าโฆษณา" } },
  "team.invite": { page: "/admin/settings?tab=team", title: { en: "Invite a teammate", th: "เชิญเพื่อนร่วมทีม" } },
  "roster.change": { page: "/admin/staff/roster", title: { en: "Change the roster", th: "เปลี่ยนตารางกะ" } },
  "roster.time_off": { page: "/admin/staff/staff", title: { en: "Record time off", th: "บันทึกวันลา" } },
  "settings.phone": { page: "/admin/settings", title: { en: "Change the resort’s phone number", th: "เปลี่ยนเบอร์โทรของรีสอร์ต" } },
  "checkout.sell_voucher": { page: "/admin/checkout", title: { en: "Sell a voucher", th: "ขายบัตรกำนัล" } },
  "checkout.sell_package": { page: "/admin/checkout", title: { en: "Sell a package", th: "ขายแพ็กเกจ" } },
} as const satisfies Record<string, { page: StaffPageHref; title: Say }>;
export type GuideId = keyof typeof GUIDE_LIST;

export const guidesOn = (page: string): GuideId[] => (Object.keys(GUIDE_LIST) as GuideId[]).filter((id) => GUIDE_LIST[id].page === page);
