import { GUIDE_LIST } from "./list";
import type { Guide, Target } from "./types";

// The Settings form has fixed English, so its controls are named by their words.
const phone: Target = { role: "textbox", name: "Contact phone", starts: true };

export const settingsPhone: Guide = {
  id: "settings.phone",
  title: GUIDE_LIST["settings.phone"].title,
  use: "the resort’s phone number that guests see",
  words: "contact telephone call business โทรศัพท์ ติดต่อ ตั้งค่า",
  who: { en: "Only the owner", th: "เจ้าของเท่านั้น" },
  scene: "settings-business",
  screens: ["computer", "phone"],
  page: { href: GUIDE_LIST["settings.phone"].page, there: phone },
  steps: [
    {
      id: "type",
      do: { en: "Type the new number in {1}.", th: "พิมพ์เบอร์ใหม่ในช่อง {1}" },
      why: { en: "Guests get this number in emails and from the AI assistant.", th: "แขกจะเห็นเบอร์นี้ในอีเมลและในคำตอบของผู้ช่วย AI" },
      moves: [{ act: "type", on: phone, text: "+66 00 111 2222" }],
      expect: { on: phone, value: "+66 00 111 2222" },
    },
    {
      id: "save",
      do: { en: "Press {1}.", th: "กด {1}" },
      moves: [{ act: "tap", on: { role: "button", name: "Save" } }],
      // The page says this only once the server has taken the change.
      expect: { on: { role: "text", name: "Saved" } },
    },
  ],
};
