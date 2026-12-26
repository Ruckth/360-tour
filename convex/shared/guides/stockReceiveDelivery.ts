import type { Guide, GuideStep, Target } from "./types";

const RECEIVE = "Commerce.stock.purchasing.receive";
const reference = "PO-261219-7KQ2M";
const box = (name: string): Target => ({ role: "textbox", name });
/** The button says what goes into stock ("Receive 30 kg"). */
const receive = (quantity: string): Target => ({
  role: "button", name: { msg: `${RECEIVE}.submit`, values: { quantity } }, within: { role: "dialog", name: "Receive delivery", starts: true },
});
const row: Target = { role: "button", name: { msg: `${RECEIVE}.actionFor`, values: { reference } }, shown: { msg: `${RECEIVE}.action` } };

const open: GuideStep = {
  id: "open",
  do: { en: "Find the order that has arrived, then press {1}.", th: "หาใบสั่งซื้อของที่มาส่ง แล้วกด {1}" },
  why: { en: "The supplier and the date are on each order.", th: "แต่ละใบบอกชื่อผู้ขายและวันที่นัดส่ง" },
  moves: [{ act: "tap", on: row }],
  expect: { on: { role: "text", name: { msg: `${RECEIVE}.filledIn` } } },
};

export const stockReceiveDelivery: Guide = {
  id: "stock.receive_delivery",
  title: { en: "Receive a delivery", th: "รับของเข้าสต็อก" },
  use: "A supplier's delivery has arrived: finding its open purchase order, checking the quantities and putting the goods into stock, also when goods are missing or broken.",
  words: "goods in supplier purchase order PO invoice damaged short รับของ ของมาส่ง ใบสั่งซื้อ ของขาด ของแตก",
  who: { en: "People with the Receiver role in Stock", th: "คนที่มีสิทธิ์ Receiver ในสต็อก" },
  scene: "stock-receive-delivery",
  screens: ["phone", "computer"],
  page: { href: "/admin/stock/purchasing", there: row },
  steps: [
    open,
    {
      id: "count",
      do: { en: "Count each item. {1} already shows how much should come.", th: "นับของทีละรายการ ช่อง {1} ใส่จำนวนที่ต้องมาส่งไว้ให้แล้ว" },
      why: { en: "Your count is different? Type your number there. Some items also ask for a lot code and expiry date.", th: "ถ้านับได้ไม่ตรง ให้พิมพ์จำนวนที่นับได้แทน บางรายการต้องใส่รหัสล็อตและวันหมดอายุด้วย" },
      moves: [{ act: "look", on: box("Accepted now") }],
      expect: { on: box("Accepted now"), value: "10" },
    },
    {
      id: "paper",
      do: { en: "Type the number from the supplier’s paper in {1}.", th: "พิมพ์เลขที่บนเอกสารของผู้ขายในช่อง {1}" },
      why: { en: "The app then warns you if the same delivery is entered twice.", th: "ถ้ามีคนบันทึกของชุดเดียวกันซ้ำ ระบบจะเตือน" },
      moves: [{ act: "type", on: box("Delivery reference / invoice #"), text: "LSS-2087" }],
      expect: { on: box("Delivery reference / invoice #"), value: "LSS-2087" },
    },
    {
      id: "receive",
      do: { en: "Check the total, then press {1}.", th: "ดูยอดรวม แล้วกด {1}" },
      why: { en: "The goods are in stock now, and the order leaves this list.", th: "ของเข้าสต็อกแล้ว และใบสั่งซื้อจะหายไปจากรายการนี้" },
      moves: [{ act: "tap", on: receive("30 kg") }],
      expect: { on: { role: "text", name: { msg: `${RECEIVE}.done`, values: { quantity: "30 kg", reference } } } },
    },
  ],
  whatIf: {
    ask: { en: "What if something is missing or broken?", th: "ถ้าของขาดหรือเสียหายล่ะ" },
    steps: [
      open,
      {
        id: "split",
        do: { en: "Type the good amount in {1} and the broken amount in {2}.", th: "พิมพ์จำนวนที่ดีในช่อง {1} และจำนวนที่เสียหายในช่อง {2}" },
        why: { en: "Here 10 were ordered: 8 are good, 1 is broken and 1 is missing. Leave out what is missing.", th: "ตัวอย่างนี้สั่ง 10 ของดี 8 เสียหาย 1 ขาด 1 ส่วนที่ขาดไม่ต้องพิมพ์" },
        moves: [{ act: "type", on: box("Accepted now"), text: "8" }, { act: "type", on: box("Rejected (optional)"), text: "1" }],
        expect: { on: { role: "radio", name: "Damaged" } },
      },
      {
        id: "reason",
        do: { en: "Choose why, such as {1}, then press {2}.", th: "เลือกเหตุผล เช่น {1} แล้วกด {2}" },
        why: { en: "Only the good ones go into stock. The order stays open for the rest.", th: "เฉพาะของดีเข้าสต็อก ใบสั่งซื้อยังเปิดรอส่วนที่เหลือ" },
        moves: [{ act: "tap", on: { role: "radio", name: "Damaged" } }, { act: "tap", on: receive("28 kg") }],
        expect: { on: { role: "text", name: "Partially received" } },
      },
    ],
  },
};
