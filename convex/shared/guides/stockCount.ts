import { GUIDE_LIST } from "./list";
import type { Guide, Target } from "./types";

const COUNT = "Commerce.stock.count";
const countOf = (name: string): Target => ({ role: "textbox", name: { msg: `${COUNT}.entry.label`, values: { name } } });
const review: Target = { role: "button", name: { msg: `${COUNT}.send.review` } };
const saved: Target = { role: "text", name: { msg: `${COUNT}.save.saved` }, starts: true };
const inSend = (msg: string): Target => ({
  role: "button", name: { msg: `${COUNT}.send.${msg}` }, within: { role: "dialog", name: { msg: `${COUNT}.send.title` } },
});
/** The total the screen shows once a count is saved: proof from the saved result, not from the box just typed in. */
const counted = (count: number): Target => ({
  role: "text", name: { msg: `${COUNT}.sheet.progress`, values: { count, total: 6, n: Math.round((count / 6) * 100) } },
});
const sent: Target = { role: "text", name: { msg: `${COUNT}.states.review` } };

export const stockCount: Guide = {
  id: "stock.count",
  title: GUIDE_LIST["stock.count"].title,
  topics: ["count stock", "stocktake", "stock count", "count shelf", "finish a count"],
  words: "stocktake count sheet shelf นับของ เช็คสต็อก",
  who: { en: "The owner, or anyone with the Receiver or Stock lead role, once a count has started", th: "เจ้าของ หรือคนที่มีสิทธิ์ Receiver หรือ Stock lead เมื่อมีรอบนับที่เริ่มแล้ว" },
  scene: "stock-count",
  screens: ["phone", "computer"],
  page: { href: GUIDE_LIST["stock.count"].page, enter: { role: "link", name: { msg: `${COUNT}.scope.branch` }, starts: true }, there: countOf("Spa robe · White / M") },
  steps: [
    {
      id: "enter",
      do: { en: "Count the shelf, then type the number beside the item.", th: "นับของบนชั้น แล้วพิมพ์จำนวนข้างรายการนั้น" },
      why: { en: "It saves by itself a moment after you stop typing.", th: "ระบบบันทึกให้เองหลังหยุดพิมพ์ครู่เดียว" },
      moves: [{ act: "type", on: countOf("Spa robe · White / M"), text: "12" }],
      expect: { on: saved },
    },
    {
      id: "zero",
      do: { en: "None on the shelf? Type 0.", th: "ไม่มีของบนชั้น ให้พิมพ์ 0" },
      why: { en: "0 is a count. An empty box means nobody has counted it yet.", th: "0 คือนับแล้ว ช่องว่างแปลว่ายังไม่มีใครนับ" },
      moves: [{ act: "type", on: countOf("Lemongrass massage oil 250 ml"), text: "0" }],
      expect: { on: counted(5) },
    },
    {
      id: "find",
      do: { en: "Long list? Use {1} to jump to an item, then type its count.", th: "รายการยาว ใช้ {1} เพื่อไปที่สินค้า แล้วพิมพ์จำนวน" },
      why: { en: "A barcode scanner types into the same box.", th: "เครื่องสแกนบาร์โค้ดใช้ช่องเดียวกันนี้" },
      moves: [
        { act: "type", on: { role: "searchbox", name: { msg: `${COUNT}.find.label` } }, text: "toner" },
        { act: "type", on: countOf("Rose water toner 100 ml"), text: "4" },
      ],
      expect: { on: counted(6) },
    },
    {
      id: "review",
      do: { en: "All counted? Press {1}.", th: "นับครบแล้ว กด {1}" },
      moves: [{ act: "tap", on: review }],
      expect: { on: inSend("send") },
    },
    {
      id: "send",
      do: { en: "Check the total, then press {1}.", th: "ดูยอดรวม แล้วกด {1}" },
      why: { en: "Your counts lock now, until a stock lead sends a line back.", th: "ยอดนับจะถูกล็อก จนกว่า Stock lead จะส่งรายการกลับมา" },
      moves: [{ act: "tap", on: inSend("send") }],
      expect: { on: sent },
    },
  ],
  whatIf: {
    ask: { en: "What if some items won’t be counted?", th: "ถ้ามีบางรายการที่จะไม่นับล่ะ" },
    steps: [
      {
        id: "some",
        do: { en: "Count what you can.", th: "นับเท่าที่นับได้" },
        why: { en: "Only taking a break? Stop here. Your counts are saved, so carry on later.", th: "ถ้าแค่พัก หยุดตรงนี้ได้เลย ยอดที่นับบันทึกไว้แล้ว กลับมานับต่อทีหลังได้" },
        moves: [{ act: "type", on: countOf("Spa robe · White / M"), text: "12" }],
        expect: { on: saved },
      },
      {
        id: "partial",
        do: { en: "Press {1}, then {2}.", th: "กด {1} แล้วกด {2}" },
        why: { en: "This ends the count. Items you didn’t count keep their old number.", th: "กดแล้วจบรอบนับนี้ รายการที่ไม่ได้นับจะคงยอดเดิม" },
        moves: [{ act: "tap", on: review }, { act: "tap", on: inSend("asPartial") }],
        expect: { on: sent },
      },
    ],
  },
};
