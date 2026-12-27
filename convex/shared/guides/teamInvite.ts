import { GUIDE_LIST } from "./list";
import type { Guide, Target } from "./types";

// Settings › Team has fixed English, so its controls are named by their words.
const invite: Target = { role: "button", name: "Invite" };
const email: Target = { role: "textbox", name: "Email" };
const desk: Target = { role: "combobox", name: "Desk" };
const link: Target = { role: "menuitem", name: "Copy sign-in link" };

export const teamInvite: Guide = {
  id: "team.invite",
  title: GUIDE_LIST["team.invite"].title,
  use: "let a new staff member sign in, with their role and branches",
  words: "invite add new staff user access account role cashier manager เชิญ เพิ่มพนักงาน พนักงานใหม่ สิทธิ์ แคชเชียร์ ผู้จัดการ เข้าสู่ระบบ",
  who: { en: "Only the owner", th: "เจ้าของเท่านั้น" },
  scene: "settings-team",
  screens: ["computer", "phone"],
  page: { href: GUIDE_LIST["team.invite"].page, there: invite },
  steps: [
    {
      id: "open",
      do: { en: "Press {1}.", th: "กด {1}" },
      moves: [{ act: "tap", on: invite }],
      expect: { on: email },
    },
    {
      id: "email",
      do: { en: "Type their email in {1}.", th: "พิมพ์อีเมลของเขาในช่อง {1}" },
      why: { en: "They must sign in with exactly this address. Already in the list? Change them there instead.", th: "เขาต้องเข้าสู่ระบบด้วยอีเมลนี้เท่านั้น ถ้ามีชื่ออยู่ในรายการแล้ว ให้แก้ที่รายการนั้น" },
      moves: [{ act: "type", on: email, text: "kanya@example.com" }],
      expect: { on: email, value: "kanya@example.com" },
    },
    {
      id: "role",
      do: { en: "Press {1} and choose what they can do, such as {2}.", th: "กด {1} แล้วเลือกสิ่งที่เขาทำได้ เช่น {2}" },
      why: { en: "A cashier uses Checkout. A manager also runs the desk. Check the branches below.", th: "แคชเชียร์ใช้หน้าคิดเงิน ผู้จัดการดูแลงานหน้าเคาน์เตอร์ด้วย ตรวจสาขาด้านล่างด้วย" },
      moves: [{ act: "tap", on: desk }, { act: "tap", on: { role: "option", name: "Manager" } }],
      expect: { on: { role: "text", name: "Manager" } },
    },
    {
      id: "send",
      do: { en: "Press {1}.", th: "กด {1}" },
      why: { en: "The app sends no email. This only lets that address in.", th: "แอปไม่ได้ส่งอีเมลให้ ขั้นนี้แค่เปิดสิทธิ์ให้อีเมลนั้น" },
      moves: [{ act: "tap", on: { role: "button", name: "Send invite" } }],
      expect: { on: { role: "text", name: "Invited Kanya. They sign in with kanya@example.com to activate it." } },
    },
    {
      id: "link",
      do: { en: "Press ⋯ beside their name, then {end}, and send them the link yourself.", th: "กด ⋯ ข้างชื่อเขา แล้วกด {end} จากนั้นส่งลิงก์ให้เขาเอง" },
      why: { en: "Within 14 days they open it, sign in with that email and press Activate access.", th: "ภายใน 14 วัน เขาเปิดลิงก์ เข้าสู่ระบบด้วยอีเมลนั้น แล้วกด Activate access" },
      moves: [{ act: "tap", on: { role: "button", name: "More for Kanya" } }],
      expect: { on: link },
    },
  ],
  whatIf: {
    ask: { en: "Typed the wrong email?", th: "พิมพ์อีเมลผิด?" },
    steps: [
      {
        id: "change",
        do: { en: "Press {1} beside the wrong one.", th: "กด {1} ข้างรายการที่ผิด" },
        moves: [{ act: "tap", on: { role: "button", name: "Change roles for Narni", shown: "Change" } }],
        expect: { on: { role: "combobox", name: "Desk role for Narni" } },
      },
      {
        id: "none",
        do: { en: "Press Desk and choose {2}.", th: "กดช่อง Desk แล้วเลือก {2}" },
        moves: [{ act: "tap", on: { role: "combobox", name: "Desk role for Narni" } }, { act: "tap", on: { role: "option", name: "None" } }],
        expect: { on: { role: "button", name: "Remove" } },
      },
      {
        id: "remove",
        do: { en: "Press {1}.", th: "กด {1}" },
        why: { en: "Then invite them again with the right email.", th: "จากนั้นเชิญใหม่ด้วยอีเมลที่ถูกต้อง" },
        moves: [{ act: "tap", on: { role: "button", name: "Remove" } }],
        expect: { on: { role: "text", name: "Removed Narni from the desk." } },
      },
    ],
  },
};
