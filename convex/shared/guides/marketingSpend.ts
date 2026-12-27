import { GUIDE_LIST } from "./list";
import type { Guide, Target } from "./types";

// The Marketing pages have fixed English, so their controls are named by their words.
const row: Target = { role: "button", name: "Actions for Low season" };
const add: Target = { role: "button", name: "Add spend" };
const inDialog = { within: { role: "dialog", name: "Add spend" } } as const;
const amount: Target = { role: "textbox", name: "Amount (THB, incl. VAT)" };
const lastWeek: Target = { role: "radio", name: "Last week" };
const edit: Target = { role: "button", name: "Edit" };

export const marketingSpend: Guide = {
  id: "marketing.spend",
  title: GUIDE_LIST["marketing.spend"].title,
  use: "money paid for ads, put on a campaign so ROAS is right",
  words: "ad spend cost budget invoice ROAS facebook google ads ค่าโฆษณา ค่าแอด งบโฆษณา ใบแจ้งหนี้",
  who: { en: "The owner, a Marketing lead or a Marketing finance person", th: "เจ้าของ หัวหน้าการตลาด หรือฝ่ายการเงินของการตลาด" },
  scene: "marketing-campaigns",
  screens: ["computer", "phone"],
  page: { href: GUIDE_LIST["marketing.spend"].page, there: row },
  steps: [
    {
      id: "open",
      do: { en: "Press the ⋯ button beside the campaign, then {2}.", th: "กดปุ่ม ⋯ ข้างแคมเปญ แล้วกด {2}" },
      moves: [{ act: "tap", on: row }, { act: "tap", on: add }],
      expect: { on: amount },
    },
    {
      id: "amount",
      do: { en: "Type what you paid in {1}.", th: "พิมพ์จำนวนเงินที่จ่ายในช่อง {1}" },
      why: { en: "The whole bill, with VAT, in baht.", th: "ยอดเต็มตามบิล รวม VAT เป็นเงินบาท" },
      moves: [{ act: "type", on: amount, text: "2500" }],
      expect: { on: amount, value: "2500" },
    },
    {
      id: "days",
      do: { en: "Choose the days it paid for, such as {1}.", th: "เลือกช่วงวันที่โฆษณาทำงาน เช่น {1}" },
      why: { en: "The money is split evenly over those days. You can also set From and To.", th: "ระบบจะเฉลี่ยเงินเท่ากันทุกวันในช่วงนั้น หรือกำหนดวันเองที่ From และ To ก็ได้" },
      moves: [{ act: "tap", on: lastWeek }],
      expect: { on: lastWeek, checked: true },
    },
    {
      id: "save",
      do: { en: "Press {1}.", th: "กด {1}" },
      moves: [{ act: "tap", on: { ...add, ...inDialog } }],
      expect: { on: { role: "text", name: "Added spend to Low season" } },
    },
  ],
  whatIf: {
    ask: { en: "Typed the wrong amount?", th: "พิมพ์ยอดเงินผิด?" },
    steps: [
      {
        id: "campaign",
        do: { en: "Press the ⋯ button beside the campaign, then {2}.", th: "กดปุ่ม ⋯ ข้างแคมเปญ แล้วกด {2}" },
        why: { en: "A finance person sees View details instead of Edit.", th: "ฝ่ายการเงินจะเห็นปุ่ม View details แทน Edit" },
        moves: [{ act: "tap", on: row }, { act: "tap", on: edit }],
        expect: { on: { role: "button", name: "Actions for spend", starts: true } },
      },
      {
        id: "entry",
        do: { en: "Press the ⋯ button beside the wrong line, then {2}.", th: "กดปุ่ม ⋯ ข้างรายการที่ผิด แล้วกด {2}" },
        moves: [{ act: "tap", on: { role: "button", name: "Actions for spend", starts: true } }, { act: "tap", on: edit }],
        expect: { on: amount, value: "1,800" },
      },
      {
        id: "fix",
        do: { en: "Type the right amount in {1}.", th: "พิมพ์ยอดที่ถูกต้องในช่อง {1}" },
        moves: [{ act: "type", on: amount, text: "1500" }],
        expect: { on: amount, value: "1500" },
      },
      {
        id: "again",
        do: { en: "Press {1}.", th: "กด {1}" },
        why: { en: "To remove a line, press Delete here instead.", th: "ถ้าต้องการลบรายการ กด Delete ในหน้านี้แทน" },
        moves: [{ act: "tap", on: { role: "button", name: "Save", within: { role: "dialog", name: "Edit spend" } } }],
        expect: { on: { role: "text", name: "Spend saved" } },
      },
    ],
  },
};
