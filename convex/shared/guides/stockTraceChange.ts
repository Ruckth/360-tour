import type { Guide, Target } from "./types";

const itemBtn: Target = { role: "button", name: "Item / SKU" };
const itemPicker = { role: "dialog" as const, name: "Filter activity by item" };
const itemSearch: Target = { role: "searchbox", name: "Search items by name or SKU", within: itemPicker };
const pickOil: Target = { role: "button", name: "Lemongrass massage oil", starts: true, within: itemPicker };
const reasonSelect: Target = { role: "combobox", name: "Reason" };
const damagedOpt: Target = { role: "option", name: "Damaged" };
const movementChange: Target = { role: "text", name: "15 → 13" };
const detailsSheet = { role: "dialog" as const, name: "Movement details" };
const reasonProof: Target = { role: "text", name: "Damaged: Two bottles slipped in storeroom", within: detailsSheet };

export const stockTraceChange: Guide = {
  id: "stock.trace_change",
  title: { en: "Find out why a number changed", th: "ดูว่าทำไมยอดสต็อกเปลี่ยน" },
  use: "Checking stock activity to find an item’s movements, narrow the list, and open one to see who changed it, when, and why.",
  words: "activity history ledger movements who changed why missing stock ประวัติ ความเคลื่อนไหว สต็อกหาย ใครแก้",
  scene: "stock-activity",
  screens: ["computer", "phone"],
  page: { href: "/admin/stock/activity", there: itemBtn },
  steps: [
    {
      id: "openItem",
      do: { en: "Press {1} to pick the item you want to check.", th: "กด {1} เพื่อเลือกสินค้าที่ต้องการตรวจ" },
      moves: [{ act: "tap", on: itemBtn }],
      expect: { on: itemSearch },
    },
    {
      id: "pickItem",
      do: { en: "Type the item’s name, then press it in the list.", th: "พิมพ์ชื่อสินค้า แล้วกดเลือกรายการนั้น" },
      moves: [
        { act: "type", on: itemSearch, text: "oil" },
        { act: "tap", on: pickOil },
      ],
      expect: { on: { role: "button", name: "Clear item" } },
    },
    {
      id: "narrow",
      do: { en: "Narrow the list: press {1}, then pick {2}.", th: "กรองรายการให้แคบลง กด {1} แล้วเลือก {2}" },
      why: { en: "You can also filter by type, staff, or date.", th: "สามารถกรองตามประเภท พนักงาน หรือวันที่ได้เช่นกัน" },
      moves: [
        { act: "tap", on: reasonSelect },
        { act: "tap", on: damagedOpt },
      ],
      expect: { on: { role: "text", name: "Damaged" } },
    },
    {
      id: "inspect",
      do: { en: "Press the movement to open its details.", th: "กดที่รายการนั้นเพื่อดูรายละเอียด" },
      why: { en: "You can see who made the change, when it happened, and the reason.", th: "จะเห็นว่าใครเป็นคนทำ ทำเมื่อไร และเพราะอะไร" },
      moves: [{ act: "tap", on: movementChange }],
      expect: { on: reasonProof },
    },
  ],
  whatIf: {
    ask: { en: "What if I know who made the change?", th: "ถ้ารู้ว่าใครเป็นคนทำล่ะ" },
    steps: [
      {
        id: "byStaff",
        do: { en: "Press {1}, then type part of their email.", th: "กด {1} แล้วพิมพ์บางส่วนของอีเมลพนักงาน" },
        moves: [
          { act: "tap", on: { role: "button", name: "Staff" } },
          { act: "type", on: { role: "textbox", name: "Staff name or email" }, text: "narin" },
        ],
        expect: { on: { role: "button", name: "narin" } },
      },
      {
        id: "open",
        do: { en: "Press {1} to close the filter box, then press the movement.", th: "กด {1} เพื่อปิดช่องค้นหา แล้วกดที่รายการนั้น" },
        moves: [
          { act: "tap", on: { role: "button", name: "narin" } },
          { act: "tap", on: movementChange },
        ],
        expect: { on: reasonProof },
      },
    ],
  },
};
