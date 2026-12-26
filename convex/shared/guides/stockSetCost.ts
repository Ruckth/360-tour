import type { Guide, Target } from "./types";

const VAL = "Commerce.stock.valuation";
const NEEDS = `${VAL}.needsCost`;
const SHEET = `${VAL}.sheet`;
const sheet = { role: "dialog" as const, name: { msg: `${SHEET}.title` } };
const needsCostTab: Target = { role: "tab", name: { msg: `${VAL}.views.needsCost` } };
const enterBtn: Target = { role: "button", name: { msg: `${NEEDS}.enterFor`, values: { item: "Himalayan bath salt · Fine" } }, shown: { msg: `${NEEDS}.enter` } };
const priceBox = (per: string): Target => ({ role: "textbox", name: { msg: `${SHEET}.priceLabel`, values: { per } }, within: sheet });
const invoiceReason: Target = { role: "button", name: { msg: `${SHEET}.reasons.invoice` }, within: sheet };
const saveBtn = (cost: string): Target => ({ role: "button", name: { msg: `${SHEET}.submitNext`, values: { cost } }, within: sheet });
/** The cost is saved: the same window now asks for the next item. */
const savedProof: Target = { role: "text", name: "Rose water toner · 100 ml", starts: true, within: sheet };

export const stockSetCost: Guide = {
  id: "stock.set_cost",
  title: { en: "Give an item its cost", th: "ใส่ต้นทุนสินค้า" },
  use: "Finding items with no cost in Stock Valuation, entering the unit or pack price from an invoice, and saving it so stock value updates.",
  words: "valuation unit cost missing cost needs a cost price invoice ต้นทุน มูลค่าสต็อก ไม่มีต้นทุน ใส่ราคาทุน",
  who: { en: "The owner, or anyone with the Buyer or Stock lead role", th: "เจ้าของ หรือคนที่มีสิทธิ์ Buyer หรือ Stock lead" },
  scene: "stock-valuation",
  screens: ["computer", "phone"],
  page: { href: "/admin/stock/valuation", there: needsCostTab },
  steps: [
    {
      id: "tab",
      do: { en: "Open {1} to see items missing a cost.", th: "เปิดแถบ {1} เพื่อดูรายการที่ยังไม่มีต้นทุน" },
      why: { en: "Until you enter the real cost, stock value counts them as ฿0 or at an estimate.", th: "ระหว่างนี้มูลค่าสต็อกคิดเป็น ฿0 หรือราคาประมาณการ จนกว่าจะใส่ต้นทุนจริง" },
      moves: [{ act: "tap", on: needsCostTab }],
      expect: { on: enterBtn },
    },
    {
      id: "open",
      do: { en: "Press {1} beside the item.", th: "กด {1} ข้างรายการนั้น" },
      moves: [{ act: "tap", on: enterBtn }],
      expect: { on: priceBox("Bag") },
    },
    {
      id: "price",
      do: { en: "Type what you paid in {1}.", th: "พิมพ์ราคาที่ซื้อในช่อง {1}" },
      why: { en: "Check the unit above it first, so your price matches the bill.", th: "ดูหน่วยที่อยู่ด้านบนก่อน ให้ตรงกับราคาในบิล" },
      moves: [{ act: "type", on: priceBox("Bag"), text: "450" }],
      expect: { on: saveBtn("฿450") },
    },
    {
      id: "save",
      do: { en: "Pick where the cost came from, such as {1}, then press {2}.", th: "เลือกที่มาของต้นทุน เช่น {1} แล้วกด {2}" },
      why: { en: "Check the price first: a saved cost can’t be changed here. Then the next item opens by itself.", th: "ตรวจราคาก่อนกด เพราะบันทึกแล้วแก้ที่นี่ไม่ได้ จากนั้นรายการถัดไปจะเปิดเอง" },
      moves: [
        { act: "tap", on: invoiceReason },
        { act: "tap", on: saveBtn("฿450") },
      ],
      expect: { on: savedProof },
    },
  ],
  whatIf: {
    ask: { en: "What if the invoice shows the price per kg, not per bag?", th: "ถ้าบิลบอกราคาต่อ กก. ไม่ใช่ต่อถุงล่ะ" },
    steps: [
      {
        id: "openAgain",
        do: { en: "Open {1}, then press {2}.", th: "เปิดแถบ {1} แล้วกด {2}" },
        moves: [{ act: "tap", on: needsCostTab }, { act: "tap", on: enterBtn }],
        expect: { on: priceBox("Bag") },
      },
      {
        id: "switchPer",
        do: { en: "Switch to {1} at the top of the box.", th: "เปลี่ยนเป็น {1} ที่ด้านบนของหน้าต่าง" },
        moves: [{ act: "tap", on: { role: "radio", name: "kg", within: sheet } }],
        expect: { on: priceBox("kg") },
      },
      {
        id: "enterUnitPrice",
        do: { en: "Type the price per kg in {1}.", th: "พิมพ์ราคาต่อ กก. ในช่อง {1}" },
        moves: [{ act: "type", on: priceBox("kg"), text: "90" }],
        expect: { on: saveBtn("฿90") },
      },
      {
        id: "saveUnitPrice",
        do: { en: "Pick {1}, then press {2}.", th: "เลือก {1} แล้วกด {2}" },
        why: { en: "Check the price first: a saved cost can’t be changed here.", th: "ตรวจราคาก่อนกด เพราะบันทึกแล้วแก้ที่นี่ไม่ได้" },
        moves: [{ act: "tap", on: invoiceReason }, { act: "tap", on: saveBtn("฿90") }],
        expect: { on: savedProof },
      },
    ],
  },
};
