import { GUIDE_LIST } from "./list";
import type { Guide, Target } from "./types";

const PRICE = "฿2,000";
const gifts: Target = { role: "tab", name: { msg: "Commerce.tabs.packagesGifts" } };
// Its name goes on with the voucher's own name and how long it is valid.
const voucher: Target = { role: "button", name: { msg: "Commerce.vouchers.presetAmount", values: { amount: PRICE } }, starts: true, shown: { msg: "Commerce.vouchers.presetAmount", values: { amount: PRICE } } };
const add: Target = { role: "button", name: { msg: "Commerce.vouchers.addToOrder" }, starts: true };
// The order beside the list has fixed English.
const cash: Target = { role: "button", name: `Cash ${PRICE}` };
const confirm: Target = { role: "button", name: `Confirm · ${PRICE} cash received` };
const slip: Target = { role: "button", name: { msg: "Commerce.buttons.giftSlip" }, starts: true };

export const checkoutSellVoucher: Guide = {
  id: "checkout.sell_voucher",
  title: GUIDE_LIST["checkout.sell_voucher"].title,
  use: "sell a gift voucher and print or share its code",
  words: "gift voucher card present code slip sell บัตรกำนัล บัตรของขวัญ เวาเชอร์ วอเชอร์ ขาย โค้ด ของขวัญ",
  who: { en: "Everyone at Checkout, once the owner has turned on voucher sales in Settings.", th: "ทุกคนที่ใช้หน้า Checkout หลังจากเจ้าของเปิดขายบัตรกำนัลใน Settings แล้ว" },
  scene: "checkout-voucher",
  screens: ["computer", "phone"],
  page: { href: GUIDE_LIST["checkout.sell_voucher"].page, there: gifts },
  steps: [
    {
      id: "gifts",
      do: { en: "Press {1}.", th: "กด {1}" },
      moves: [{ act: "tap", on: gifts }],
      expect: { on: voucher },
    },
    {
      id: "amount",
      do: { en: "Press the amount the guest wants.", th: "กดมูลค่าที่แขกต้องการ" },
      why: { en: "You can type who it is for. It is printed on the slip.", th: "พิมพ์ชื่อผู้รับได้ ชื่อจะอยู่บนใบบัตรกำนัล" },
      moves: [{ act: "tap", on: voucher }],
      expect: { on: add },
    },
    {
      id: "add",
      do: { en: "Press {1}.", th: "กด {1}" },
      moves: [{ act: "tap", on: add }],
      expect: { on: cash },
    },
    {
      id: "pay",
      do: { en: "Take the money: press {1}, then {2}.", th: "รับเงิน: กด {1} แล้วกด {2}" },
      why: { en: "Card, PromptPay and transfer work too. The code is made when the order is paid.", th: "รับบัตร พร้อมเพย์ หรือโอนเงินก็ได้ ระบบสร้างโค้ดเมื่อจ่ายเงินแล้ว" },
      moves: [{ act: "tap", on: cash }, { act: "tap", on: confirm }],
      expect: { on: slip },
    },
    {
      id: "slip",
      do: { en: "Press {1}, then print or share it.", th: "กด {1} แล้วพิมพ์หรือแชร์ให้แขก" },
      why: { en: "The code is money: give it only to the guest.", th: "โค้ดนี้ใช้แทนเงิน ให้แขกคนนั้นเท่านั้น" },
      moves: [{ act: "tap", on: slip }],
      expect: { on: { role: "text", name: "GV-7KQM-Q9XD" } },
    },
  ],
};
