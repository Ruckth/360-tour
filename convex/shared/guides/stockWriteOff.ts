import type { Guide, Target } from "./types";

const ROW = "Commerce.stock.balances.row";
const ADJUST = "Commerce.stock.balances.adjust";
const searchBox: Target = { role: "searchbox", name: "Search catalog by name or SKU" };
const writeOffBtn: Target = { role: "button", name: { msg: `${ROW}.writeOff` } };
const writeOffDialog = { role: "dialog" as const, name: { msg: `${ADJUST}.writeOffTitle`, values: { branch: "Koh Samui" } } };
const addDialog = { role: "dialog" as const, name: { msg: `${ADJUST}.addTitle`, values: { branch: "Koh Samui" } } };
const unitsIn = (within: typeof writeOffDialog): Target => ({ role: "textbox", name: { msg: `${ADJUST}.units` }, within });
const reasonIn = (code: string, within: typeof writeOffDialog): Target => ({ role: "radio", name: { msg: `${ADJUST}.reasons.${code}` }, within });
const balanceOf = (quantity: string): Target => ({ role: "button", name: { msg: `${ROW}.movements`, values: { quantity } } });
const moreOnOil: Target = { role: "button", name: "More actions for Lemongrass massage oil 250 ml" };

export const stockWriteOff: Guide = {
  id: "stock.write_off",
  title: { en: "Take broken or lost items out of stock", th: "ตัดของเสียหรือของหายออกจากสต็อก" },
  use: "Writing off broken, expired or lost items, or adding stock back after a mistake. Not for supplies a treatment uses: finishing the visit takes those out.",
  words: "write off damaged expired broken lost adjust remove add back ตัดสต็อก ของเสีย หมดอายุ หาย ชำรุด",
  who: { en: "Anyone with the Stock lead role", th: "คนที่มีสิทธิ์ Stock lead" },
  scene: "stock-balances",
  screens: ["phone", "computer"],
  page: { href: "/admin/stock/balances", there: searchBox },
  steps: [
    {
      id: "find",
      do: { en: "Type the item’s name or code to narrow the list.", th: "พิมพ์ชื่อหรือรหัสสินค้าเพื่อหาให้เจอเร็วขึ้น" },
      moves: [{ act: "type", on: searchBox, text: "oil" }],
      expect: { on: writeOffBtn },
    },
    {
      id: "open",
      do: { en: "Press {1} on the item.", th: "กด {1} ที่สินค้านั้น" },
      why: { en: "No such button? The item is kept by lot: open its lots and correct the lot there.", th: "ถ้าไม่มีปุ่มนี้ แปลว่าเก็บแยกล็อต ให้เปิดดูล็อตของสินค้าแล้วแก้ที่ล็อตนั้น" },
      moves: [{ act: "tap", on: writeOffBtn }],
      expect: { on: unitsIn(writeOffDialog) },
    },
    {
      id: "units",
      do: { en: "Type how many to take out in {1}.", th: "พิมพ์จำนวนที่ต้องการตัดออกในช่อง {1}" },
      why: { en: "The line beside it shows how many will stay on hand.", th: "ตัวเลขข้างๆ จะบอกยอดที่จะเหลือในสต็อก" },
      moves: [{ act: "type", on: unitsIn(writeOffDialog), text: "2" }],
      expect: { on: { role: "button", name: { msg: `${ADJUST}.writeOffUnits`, values: { quantity: "2" } }, within: writeOffDialog } },
    },
    {
      id: "reason",
      do: { en: "Pick why it left stock, such as {1}.", th: "เลือกเหตุผลที่ตัดออก เช่น {1}" },
      why: { en: "Another reason? Pick the last one and add a short note. Supplies listed on a treatment come out by themselves.", th: "เหตุผลอื่นให้เลือกตัวสุดท้ายแล้วพิมพ์โน้ตสั้นๆ ส่วนของที่ผูกไว้กับทรีตเมนต์ ระบบตัดให้เอง" },
      moves: [{ act: "tap", on: reasonIn("damaged", writeOffDialog) }],
      expect: { on: reasonIn("damaged", writeOffDialog), checked: true },
    },
    {
      id: "save",
      do: { en: "Press {1} to save.", th: "กด {1} เพื่อบันทึก" },
      why: { en: "The new number shows on the row right away.", th: "ยอดใหม่จะขึ้นที่แถวสินค้าทันที" },
      moves: [{ act: "tap", on: { role: "button", name: { msg: `${ADJUST}.writeOffUnits`, values: { quantity: "2" } }, within: writeOffDialog } }],
      expect: { on: balanceOf("10") },
    },
  ],
  whatIf: {
    ask: { en: "What if I took out too many, or found it again?", th: "ถ้าตัดออกเกิน หรือหาของเจอล่ะ" },
    steps: [
      {
        id: "findAgain",
        do: { en: "Find the item in the list.", th: "ค้นหาสินค้านั้นในรายการ" },
        moves: [{ act: "type", on: searchBox, text: "oil" }],
        expect: { on: moreOnOil },
      },
      {
        id: "openAdd",
        do: { en: "Open the item’s ⋯ menu, then press {2}.", th: "เปิดเมนู ⋯ ของสินค้า แล้วกด {2}" },
        moves: [
          { act: "tap", on: moreOnOil },
          { act: "tap", on: { role: "menuitem", name: { msg: `${ROW}.addBack` } } },
        ],
        expect: { on: unitsIn(addDialog) },
      },
      {
        id: "addBack",
        do: { en: "Pick {1}, then press {2}.", th: "เลือก {1} แล้วกด {2}" },
        why: { en: "Change the number first if more than 1 came back.", th: "ถ้าได้คืนมากกว่า 1 ชิ้น ให้แก้จำนวนก่อนกดบันทึก" },
        moves: [
          { act: "tap", on: reasonIn("found", addDialog) },
          { act: "tap", on: { role: "button", name: { msg: `${ADJUST}.addUnits`, values: { quantity: "1" } }, within: addDialog } },
        ],
        expect: { on: balanceOf("13") },
      },
    ],
  },
};
