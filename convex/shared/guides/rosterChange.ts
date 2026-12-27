import { GUIDE_LIST } from "./list";
import type { Guide, Target } from "./types";

// The roster has fixed English, so its controls are named by their words. A day is a cell of the week on a computer
// and a button of one day's list on a phone, with the same name.
const day = (person: string, hours: string, shown = person): Target => ({ role: "gridcell", phoneRole: "button", name: `${person}, Fri 25 Dec: ${hours}`, starts: true, shown });
const evening: Target = { role: "button", name: "Evening", starts: true };
const off: Target = { role: "button", name: "Off" };
const undo: Target = { role: "button", name: "Undo" };

export const rosterChange: Guide = {
  id: "roster.change",
  title: GUIDE_LIST["roster.change"].title,
  use: "who works which hours on which day, or a day off",
  words: "roster schedule shift hours day off rota ตารางกะ ตารางงาน กะ เวลาทำงาน วันหยุด สลับกะ",
  who: { en: "The owner or a manager", th: "เจ้าของหรือผู้จัดการ" },
  scene: "staff-roster",
  screens: ["computer", "phone"],
  page: { href: GUIDE_LIST["roster.change"].page, there: { role: "button", name: "Today" } },
  steps: [
    {
      id: "day",
      do: { en: "Press {1}’s day that you want to change.", th: "กดวันของ {1} ที่ต้องการเปลี่ยน" },
      why: { en: "Press more days to change them together.", th: "กดหลายวันเพื่อเปลี่ยนพร้อมกันได้" },
      moves: [{ act: "tap", on: day("Mali", "09:00 to 17:00") }],
      expect: { on: { role: "text", name: "1 cell selected" } },
    },
    {
      id: "hours",
      do: { en: "Press the new hours, such as {1}.", th: "กดเวลาทำงานใหม่ เช่น {1}" },
      why: { en: "Custom… sets your own hours, but not past midnight. Off gives a day off.", th: "Custom… ใช้กำหนดเวลาเอง แต่ข้ามเที่ยงคืนไม่ได้ กด Off เพื่อให้หยุด" },
      moves: [{ act: "tap", on: evening }],
      expect: { on: day("Mali", "14:00 to 22:00") },
    },
    {
      id: "check",
      do: { en: "Changed the wrong day? {1} takes back the last roster change.", th: "เปลี่ยนผิดวัน? กด {1} เพื่อย้อนการเปลี่ยนล่าสุด" },
      moves: [{ act: "look", on: undo }],
      expect: { on: undo },
    },
  ],
  whatIf: {
    ask: { en: "Somebody is booked that day?", th: "วันนั้นมีนัดอยู่?" },
    steps: [
      {
        id: "booked",
        do: { en: "Press {1}’s day.", th: "กดวันของ {1}" },
        moves: [{ act: "tap", on: day("Narin", "09:00 to 17:00") }],
        expect: { on: { role: "text", name: "1 cell selected" } },
      },
      {
        id: "refused",
        do: { en: "Press {1}. The app says no and lists the appointment.", th: "กด {1} แอปจะไม่ยอม และแสดงนัดที่ติดอยู่" },
        why: { en: "Nothing changed. Move or cancel the appointment on the calendar first.", th: "ยังไม่มีอะไรเปลี่ยน ให้ย้ายหรือยกเลิกนัดในปฏิทินก่อน" },
        moves: [{ act: "tap", on: off }],
        expect: { on: { role: "text", name: "Off would leave 1 appointment outside working hours" } },
      },
    ],
  },
};
