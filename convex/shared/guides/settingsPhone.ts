import { GUIDE_LIST } from "./list";
import type { Guide, Target } from "./types";

// The Settings form has fixed English, so its controls are named by their words.
const phone: Target = { role: "textbox", name: "Contact phone", starts: true };

export const settingsPhone: Guide = {
  id: "settings.phone",
  title: GUIDE_LIST["settings.phone"].title,
  topics: ["change resort phone number", "change contact phone", "change phone number", "update business phone"],
  who: { en: "Only the owner", th: "เจ้าของเท่านั้น" },
  scene: "settings-business",
  screens: ["computer", "phone"],
  page: { href: GUIDE_LIST["settings.phone"].page, there: phone },
  steps: [
    {
      id: "type",
      do: { en: "Type the new number in {1}.", th: "พิมพ์เบอร์ใหม่ในช่อง {1}" },
      why: { en: "Guest emails, the website and the AI assistant give guests this number.", th: "อีเมลถึงแขก เว็บไซต์ และผู้ช่วย AI จะบอกเบอร์นี้แก่แขก" },
      moves: [{ act: "type", on: phone, text: "+66 77 123 456" }],
      expect: { on: phone, value: "+66 77 123 456" },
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
