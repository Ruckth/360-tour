import { GUIDE_LIST } from "./list";
import type { Guide, Target } from "./types";

// The Marketing pages have fixed English, so their controls are named by their words.
const newLink: Target = { role: "button", name: "New link" };
const name: Target = { role: "textbox", name: "Name" };
const campaign: Target = { role: "combobox", name: "Campaign", within: { role: "dialog", name: "New link" } };
const create: Target = { role: "button", name: "Create & copy" };
const pause: Target = { role: "button", name: "Pause" };

export const marketingLink: Guide = {
  id: "marketing.link",
  title: GUIDE_LIST["marketing.link"].title,
  use: "a short link or QR that shows where guests came from",
  words: "tracking link short URL QR share pause ลิงก์ ลิงก์สั้น คิวอาร์ แชร์ ติดตาม ที่มาของแขก",
  who: { en: "The owner or a Marketing lead. An editor can only save a draft.", th: "เจ้าของหรือหัวหน้าการตลาด ผู้แก้ไข (editor) บันทึกได้แค่ฉบับร่าง" },
  scene: "marketing-links",
  screens: ["computer", "phone"],
  page: { href: GUIDE_LIST["marketing.link"].page, there: newLink },
  steps: [
    {
      id: "new",
      do: { en: "Press {1}.", th: "กด {1}" },
      moves: [{ act: "tap", on: newLink }],
      expect: { on: name },
    },
    {
      id: "name",
      do: { en: "Type where you will share it in {1}.", th: "พิมพ์ในช่อง {1} ว่าจะแชร์ลิงก์ที่ไหน" },
      why: { en: "The short address is made from these words.", th: "ที่อยู่ลิงก์สั้นสร้างจากคำเหล่านี้" },
      moves: [{ act: "type", on: name, text: "Facebook post" }],
      expect: { on: name, value: "Facebook post" },
    },
    {
      id: "campaign",
      do: { en: "Press {1} and choose {2}.", th: "กด {1} แล้วเลือก {2}" },
      why: { en: "Visits from this link are counted under that campaign.", th: "ยอดเข้าชมจากลิงก์นี้จะนับรวมในแคมเปญนั้น" },
      moves: [{ act: "tap", on: campaign }, { act: "tap", on: { role: "option", name: "Low season" } }],
      expect: { on: { role: "text", name: "Low season", within: { role: "dialog", name: "New link" } } },
    },
    {
      id: "create",
      do: { en: "Press {1}.", th: "กด {1}" },
      why: { en: "The link goes live and opens the booking page, unless you change Opens. Paste it where you share.", th: "ลิงก์ใช้งานได้ทันทีและจะเปิดหน้าจอง (เว้นแต่จะเปลี่ยนที่ Opens) จากนั้นนำลิงก์ไปวางในที่ที่จะแชร์" },
      moves: [{ act: "tap", on: create }],
      expect: { on: { role: "text", name: "Link live", starts: true } },
    },
  ],
  whatIf: {
    ask: { en: "Want to stop a link’s offer?", th: "อยากหยุดโปรของลิงก์?" },
    steps: [
      {
        id: "menu",
        do: { en: "Press the ⋯ button beside the link.", th: "กดปุ่ม ⋯ ข้างลิงก์นั้น" },
        moves: [{ act: "tap", on: { role: "button", name: "More actions for /line" } }],
        expect: { on: pause },
      },
      {
        id: "pause",
        do: { en: "Press {1}.", th: "กด {1}" },
        why: { en: "The link still opens the page, but without its coupon. Resume brings it back.", th: "ลิงก์ยังเปิดหน้าเว็บได้ แต่จะไม่มีคูปอง กด Resume เพื่อให้กลับมา" },
        moves: [{ act: "tap", on: pause }],
        expect: { on: { role: "text", name: "Paused /line" } },
      },
    ],
  },
};
