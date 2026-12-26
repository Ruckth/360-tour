import type { Guide, GuideStep, Target } from "./types";

const TRANSFERS = "Commerce.stock.transfers";
const newTransferBtn: Target = { role: "button", name: "New transfer" };
const sheet = { role: "dialog" as const, name: "New branch transfer" };
const picker = { role: "dialog" as const, name: "Add items to transfer" };
const addItemBtn: Target = { role: "button", name: "Add item", within: sheet };
const pickOil: Target = { role: "button", name: "Lemongrass massage oil", starts: true, within: picker };
const addSelectedBtn: Target = { role: "button", name: "Add 1 item", within: picker };
const qtyBox: Target = { role: "textbox", name: "Quantity", within: sheet };
const createSendBtn: Target = { role: "button", name: { msg: `${TRANSFERS}.createSend` }, within: sheet };
const saveDraftBtn: Target = { role: "button", name: { msg: `${TRANSFERS}.saveDraft` }, within: sheet };
const confirmSendBtn: Target = { role: "button", name: { msg: `${TRANSFERS}.sendUnits`, values: { units: 4 } } };

const open: GuideStep = {
  id: "open",
  do: { en: "Press {1} to start a transfer from this branch.", th: "กด {1} เพื่อเริ่มโอนสินค้าจากสาขานี้" },
  why: { en: "Check the destination branch at the top if you send to more than one branch.", th: "ถ้าส่งไปหลายสาขา ให้ตรวจชื่อสาขาปลายทางด้านบนก่อน" },
  moves: [{ act: "tap", on: newTransferBtn }],
  expect: { on: addItemBtn },
};

const pick: GuideStep = {
  id: "pick",
  do: { en: "Press {1}, then tap the item you want to send.", th: "กด {1} แล้วแตะเลือกสินค้าที่จะส่ง" },
  why: { en: "You can tap several items here to send them together.", th: "แตะเลือกหลายรายการพร้อมกันได้" },
  moves: [{ act: "tap", on: addItemBtn }, { act: "tap", on: pickOil }],
  expect: { on: addSelectedBtn },
};

const quantity: GuideStep = {
  id: "quantity",
  do: { en: "Press {1}, then type how many to send in {2}.", th: "กด {1} แล้วพิมพ์จำนวนที่จะส่งในช่อง {2}" },
  why: { en: "The line underneath shows how many are free to send after holds.", th: "บรรทัดด้านล่างจะบอกจำนวนที่ส่งได้จริงหลังหักของที่จองไว้" },
  moves: [{ act: "tap", on: addSelectedBtn }, { act: "type", on: qtyBox, text: "4" }],
  expect: { on: qtyBox, value: "4" },
};

export const stockSendTransfer: Guide = {
  id: "stock.send_transfer",
  title: { en: "Send stock to another branch", th: "โอนสต็อกไปสาขาอื่น" },
  use: "Creating a branch stock transfer, picking items and quantities, and dispatching it so the other branch can receive it, or saving a draft first.",
  words: "transfer send branch dispatch move stock in transit draft โอนสต็อก ส่งของ ย้ายสาขา ร่าง",
  who: { en: "Staff with the Requester and Buyer roles in Stock", th: "พนักงานที่มีสิทธิ์ Requester และ Buyer ในสต็อก" },
  scene: "stock-transfers",
  screens: ["computer", "phone"],
  page: { href: "/admin/stock/expansion", there: newTransferBtn },
  steps: [
    open,
    pick,
    quantity,
    {
      id: "send",
      do: { en: "Press {1}.", th: "กด {1}" },
      why: { en: "Add a driver note first if the other branch needs one.", th: "ถ้ามีโน้ตถึงคนขับหรือสาขาปลายทาง ใส่ไว้ก่อนกดส่งได้" },
      moves: [{ act: "tap", on: createSendBtn }],
      expect: { on: confirmSendBtn },
    },
    {
      id: "confirm",
      do: { en: "Check the branches and total, then press {1}.", th: "ดูชื่อสาขาและจำนวนรวม แล้วกด {1}" },
      why: { en: "Stock leaves this branch now. The other branch will see it under Incoming to receive.", th: "สต็อกจะออกจากสาขานี้ทันที และสาขาปลายทางจะเห็นในรายการ Incoming เพื่อกดรับ" },
      moves: [{ act: "tap", on: confirmSendBtn }],
      expect: { on: { role: "text", name: "In transit" } },
    },
  ],
  whatIf: {
    ask: { en: "What if the items aren’t ready to leave yet?", th: "ถ้าของยังไม่พร้อมส่งออกตอนนี้ล่ะ" },
    steps: [
      open,
      pick,
      quantity,
      {
        id: "draft",
        do: { en: "Press {1} instead of sending now.", th: "กด {1} แทนการส่งทันที" },
        why: { en: "Nothing leaves stock yet. Open the draft later to edit, cancel, or send it.", th: "สต็อกจะยังไม่ลด เปิดรายการร่างนี้ทีหลังเพื่อแก้ไข ยกเลิก หรือกดส่งได้" },
        moves: [{ act: "tap", on: saveDraftBtn }],
        expect: { on: { role: "text", name: "Draft" } },
      },
    ],
  },
};
