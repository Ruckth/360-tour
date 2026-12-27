import { GUIDE_LIST } from "./list";
import type { Guide, Target } from "./types";

// Staff pages have fixed English, so their controls are named by their words.
const add: Target = { role: "button", name: "Add time off" };
const save: Target = { ...add, within: { role: "dialog", name: "Add time off" } };
const tick = (person: string): Target => ({ role: "checkbox", name: person });
const sick: Target = { role: "button", name: "Sick" };

export const rosterTimeOff: Guide = {
  id: "roster.time_off",
  title: GUIDE_LIST["roster.time_off"].title,
  use: "a sick day or leave, so nobody can book that person",
  words: "time off leave sick holiday training absence vacation วันลา ลาป่วย ลาพักร้อน ลากิจ อบรม ไม่มาทำงาน",
  who: { en: "The owner or a manager", th: "เจ้าของหรือผู้จัดการ" },
  scene: "staff-time-off",
  screens: ["computer", "phone"],
  page: { href: GUIDE_LIST["roster.time_off"].page, there: add },
  steps: [
    {
      id: "open",
      do: { en: "Press {1}.", th: "กด {1}" },
      moves: [{ act: "tap", on: add }],
      expect: { on: tick("Mali") },
    },
    {
      id: "who",
      do: { en: "Tick who is away, such as {1}.", th: "ติ๊กชื่อคนที่จะหยุด เช่น {1}" },
      why: { en: "You can tick more than one person.", th: "เลือกได้มากกว่าหนึ่งคน" },
      moves: [{ act: "tap", on: tick("Mali") }],
      expect: { on: tick("Mali"), checked: true },
    },
    {
      id: "why",
      do: { en: "Choose why, such as {1}.", th: "เลือกเหตุผล เช่น {1}" },
      why: { en: "From and To start on today. Change them for other days, and leave the times empty for whole days.", th: "ช่อง From และ To ตั้งเป็นวันนี้ไว้ เปลี่ยนได้ถ้าเป็นวันอื่น ถ้าหยุดทั้งวันไม่ต้องใส่เวลา" },
      moves: [{ act: "tap", on: sick }],
      expect: { on: sick, checked: true },
    },
    {
      id: "save",
      do: { en: "Press {1}.", th: "กด {1}" },
      why: { en: "Guests can’t book that person during this time.", th: "แขกจะจองคนนั้นในช่วงเวลานี้ไม่ได้" },
      moves: [{ act: "tap", on: save }],
      expect: { on: { role: "text", name: "Time off saved." } },
    },
  ],
  whatIf: {
    ask: { en: "Somebody is booked then?", th: "มีนัดในช่วงนั้น?" },
    steps: [
      {
        id: "open",
        do: { en: "Press {1}.", th: "กด {1}" },
        moves: [{ act: "tap", on: add }],
        expect: { on: tick("Narin") },
      },
      {
        id: "who",
        do: { en: "Tick {1}, who has an appointment.", th: "ติ๊ก {1} ซึ่งมีนัดอยู่" },
        moves: [{ act: "tap", on: tick("Narin") }],
        expect: { on: tick("Narin"), checked: true },
      },
      {
        id: "refused",
        do: { en: "Press {1}. That person is skipped and the appointment is listed.", th: "กด {1} ระบบจะข้ามคนนี้และแสดงนัดที่ติดอยู่" },
        why: { en: "Move or cancel the appointment, then add the time off again. Others you ticked are saved.", th: "ย้ายหรือยกเลิกนัดก่อน แล้วบันทึกวันลาอีกครั้ง คนอื่นที่ติ๊กไว้บันทึกแล้ว" },
        moves: [{ act: "tap", on: save }],
        expect: { on: { role: "text", name: "1 booked appointment in the way. Reassign or cancel them first:" } },
      },
    ],
  },
};
