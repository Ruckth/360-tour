import { GUIDE_LIST } from "./list";
import type { Guide, Target } from "./types";

const PRICE = "฿5,400";
const gifts: Target = { role: "tab", name: { msg: "Commerce.tabs.packagesGifts" } };
// Its name goes on with the price and what is inside.
const five: Target = { role: "button", name: "5 Thai massages", starts: true, shown: "5 Thai massages" };
const who: Target = { role: "textbox", name: { msg: "Commerce.packages.whoFor" } };
const maya: Target = { role: "button", name: { msg: "Commerce.vouchers.chooseGuest", values: { name: "Maya Lin" } }, shown: "Maya Lin" };
const add: Target = { role: "button", name: { msg: "Commerce.vouchers.addToOrder" }, starts: true };
// The order beside the list has fixed English.
const cash: Target = { role: "button", name: `Cash ${PRICE}` };
const confirm: Target = { role: "button", name: `Confirm · ${PRICE} cash received` };

export const checkoutSellPackage: Guide = {
  id: "checkout.sell_package",
  title: GUIDE_LIST["checkout.sell_package"].title,
  use: "sell a package of sessions to a guest",
  words: "package course pass sessions bundle massage five ten sell แพ็กเกจ แพคเกจ คอร์ส คอร์สนวด ขาย ครั้ง เหมา",
  who: { en: "Everyone at Checkout, once the owner has turned on package sales in Settings.", th: "ทุกคนที่ใช้หน้า Checkout หลังจากเจ้าของเปิดขายแพ็กเกจใน Settings แล้ว" },
  scene: "checkout-package",
  screens: ["computer", "phone"],
  page: { href: GUIDE_LIST["checkout.sell_package"].page, there: gifts },
  steps: [
    {
      id: "gifts",
      do: { en: "Press {1}.", th: "กด {1}" },
      moves: [{ act: "tap", on: gifts }],
      expect: { on: five },
    },
    {
      id: "package",
      do: { en: "Press the package the guest wants.", th: "กดแพ็กเกจที่แขกต้องการ" },
      moves: [{ act: "tap", on: five }],
      expect: { on: who },
    },
    {
      id: "guest",
      do: { en: "Type the guest’s name in {1}, then press {2}.", th: "พิมพ์ชื่อแขกในช่อง {1} แล้วกด {2}" },
      why: { en: "The sessions are theirs from now on. A new guest gets a customer page first.", th: "จำนวนครั้งในแพ็กเกจจะเป็นของแขกคนนี้ ถ้าเป็นแขกใหม่ ให้สร้างหน้าลูกค้าก่อน" },
      moves: [{ act: "type", on: who, text: "Maya" }, { act: "tap", on: maya }],
      expect: { on: { role: "text", name: { msg: "Commerce.vouchers.forName", values: { name: "Maya Lin" } } } },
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
      why: { en: "The guest can use the sessions as soon as the order is paid. On the bill of each visit, press the button that uses 1 session.", th: "จ่ายเงินแล้วแขกใช้ได้ทันที ทุกครั้งที่มา เปิดบิลของนัดนั้น แล้วกดปุ่มตัดสิทธิ์ 1 ครั้ง" },
      moves: [{ act: "tap", on: cash }, { act: "tap", on: confirm }],
      expect: { on: { role: "text", name: { msg: "Commerce.packages.contentsSessions", values: { count: 5, service: "Thai massage" } } } },
    },
  ],
};
