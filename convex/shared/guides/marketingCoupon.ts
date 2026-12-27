import { GUIDE_LIST } from "./list";
import type { Guide, Target } from "./types";

// The Marketing pages have fixed English, so their controls are named by their words.
const newCoupon: Target = { role: "link", name: "New coupon" };
const code: Target = { role: "textbox", name: "Code" };
const discount: Target = { role: "textbox", name: "Discount" };
const publish: Target = { role: "button", name: "Save & publish" };
const confirm: Target = { ...publish, within: { role: "dialog", name: "Publish SUMMER15?" } };
const more: Target = { role: "button", name: "More actions for WELCOME10" };

export const marketingCoupon: Guide = {
  id: "marketing.coupon",
  title: GUIDE_LIST["marketing.coupon"].title,
  use: "a new discount code that guests type, or stop one",
  words: "coupon discount code promo promotion voucher pause คูปอง ส่วนลด โค้ด โปรโมชัน โปรโมชั่น",
  who: { en: "The owner or a Marketing lead. An editor can only save a draft.", th: "เจ้าของหรือหัวหน้าการตลาด ผู้แก้ไข (editor) บันทึกได้แค่ฉบับร่าง" },
  scene: "marketing-coupons",
  screens: ["computer", "phone"],
  page: { href: GUIDE_LIST["marketing.coupon"].page, there: newCoupon },
  steps: [
    {
      id: "new",
      do: { en: "Press {1}.", th: "กด {1}" },
      moves: [{ act: "tap", on: newCoupon }],
      expect: { on: code },
    },
    {
      id: "code",
      do: { en: "Type a short code in {1}.", th: "พิมพ์โค้ดสั้น ๆ ในช่อง {1}" },
      why: { en: "Guests type this to get the discount. 3 to 32 letters or numbers.", th: "แขกจะพิมพ์โค้ดนี้เพื่อรับส่วนลด ใช้ตัวอักษรอังกฤษหรือตัวเลข 3 ถึง 32 ตัว" },
      moves: [{ act: "type", on: code, text: "SUMMER15" }],
      expect: { on: code, value: "SUMMER15" },
    },
    {
      id: "discount",
      do: { en: "Type how much to take off in {1}.", th: "พิมพ์ส่วนลดในช่อง {1}" },
      why: { en: "15 means 15% off. For money off, press ฿ first. It is for stays unless you change Applies to.", th: "15 คือลด 15% ถ้าลดเป็นเงินให้กด ฿ ก่อน คูปองใช้กับการเข้าพัก เว้นแต่จะเปลี่ยนที่ Applies to" },
      moves: [{ act: "type", on: discount, text: "15" }],
      expect: { on: discount, value: "15" },
    },
    {
      id: "publish",
      do: { en: "Press {1}.", th: "กด {1}" },
      moves: [{ act: "tap", on: publish }],
      expect: { on: confirm },
    },
    {
      id: "confirm",
      do: { en: "Press {1} again.", th: "กด {1} อีกครั้ง" },
      why: { en: "Guests can use the code from now on.", th: "แขกใช้โค้ดนี้ได้ตั้งแต่ตอนนี้" },
      moves: [{ act: "tap", on: confirm }],
      expect: { on: { role: "text", name: "SUMMER15 is live" } },
    },
  ],
  whatIf: {
    ask: { en: "Want to stop a coupon?", th: "อยากหยุดใช้คูปอง?" },
    steps: [
      {
        id: "menu",
        do: { en: "Press the ⋯ button beside the coupon.", th: "กดปุ่ม ⋯ ข้างคูปองนั้น" },
        moves: [{ act: "tap", on: more }],
        expect: { on: { role: "button", name: "Pause" } },
      },
      {
        id: "pause",
        do: { en: "Press {1}.", th: "กด {1}" },
        why: { en: "Guests can’t use the code while it is paused. Resume turns it back on.", th: "ระหว่างหยุดพัก แขกใช้โค้ดนี้ไม่ได้ กด Resume เพื่อเปิดใช้อีกครั้ง" },
        moves: [{ act: "tap", on: { role: "button", name: "Pause" } }],
        expect: { on: { role: "text", name: "WELCOME10 paused" } },
      },
    ],
  },
};
