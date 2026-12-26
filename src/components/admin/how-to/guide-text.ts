import type { GuideLanguage, Say } from "convex/shared/guides/types";
import { useCallback, useSyncExternalStore } from "react";
import { useLocale } from "use-intl";

/**
 * What the player says around a guide. In both languages here and not in the message files, because the reader picks
 * the guide's language: the admin itself is in English, also for people who read Thai.
 */
export const GUIDE_TEXT = {
  howTo: { en: "How to", th: "วิธีใช้" }, close: { en: "Close", th: "ปิด" }, language: { en: "Guide language", th: "ภาษาของคู่มือ" },
  step: { en: "Step", th: "ขั้นตอน" }, of: { en: "of", th: "จาก" }, list: { en: "Steps", th: "ขั้นตอน" },
  back: { en: "Back", th: "ย้อน" }, next: { en: "Next", th: "ต่อไป" }, pause: { en: "Pause", th: "หยุด" }, play: { en: "Play", th: "เล่น" }, again: { en: "Play again", th: "เล่นอีกครั้ง" },
  all: { en: "Play all steps", th: "เล่นทุกขั้นตอน" }, try: { en: "Try it yourself", th: "ลองทำเอง" }, watch: { en: "Back to watching", th: "กลับไปดู" },
  turn: { en: "Your turn:", th: "ถึงตาคุณ" }, safe: { en: "It’s only practice.", th: "แค่ฝึก ไม่มีผลจริง" }, wait: { en: "Practice. Nothing here is real.", th: "ฝึกได้เลย ไม่มีผลจริง" },
  did: { en: "You did it. The real screen works the same way.", th: "ทำได้แล้ว หน้าจริงใช้แบบเดียวกัน" },
  way: { en: "Get there", th: "ไปที่หน้านี้" }, then: { en: "then press", th: "แล้วกด" }, arrow: { en: "the arrow beside", th: "ลูกศรข้าง" }, here: { en: "You’re on the right page.", th: "ถึงหน้าที่ต้องการแล้ว" },
  main: { en: "Back to the steps", th: "กลับไปที่ขั้นตอน" }, type: { en: "type", th: "พิมพ์" }, press: { en: "press", th: "กด" }, find: { en: "look at", th: "ดูที่" },
  broken: { en: "This guide can’t play right now. Here are its steps.", th: "ตอนนี้เล่นคู่มือนี้ไม่ได้ ดูขั้นตอนเป็นข้อความได้ที่นี่" }, reload: { en: "Try again", th: "ลองอีกครั้ง" },
  lost: { en: "That went another way. Nothing real changed.", th: "ไม่ตรงกับขั้นตอนนี้ แต่ไม่มีอะไรเปลี่ยนจริง" }, retry: { en: "Start this step again", th: "เริ่มขั้นตอนนี้ใหม่" },
  share: { en: "Share", th: "แชร์" }, big: { en: "Bigger", th: "ดูแบบใหญ่" }, phone: { en: "Phone", th: "มือถือ" }, computer: { en: "Computer", th: "คอมพิวเตอร์" }, screen: { en: "Screen", th: "หน้าจอ" },
  late: { en: "That didn’t load. Check the connection, then reload the page.", th: "โหลดไม่สำเร็จ ตรวจสอบอินเทอร์เน็ตแล้วโหลดหน้าใหม่" },
  who: { en: "Who can do this:", th: "ใครทำได้:" }, open: { en: "Open", th: "เปิด" }, others: { en: "All guides", th: "คู่มือทั้งหมด" },
  help: { en: "Did this help?", th: "ช่วยได้ไหม" }, yes: { en: "Yes", th: "ได้" }, no: { en: "Not yet", th: "ยังไม่ได้" },
  where: { en: "Where did you get stuck?", th: "ติดที่ขั้นตอนไหน" }, thanks: { en: "Thanks. Your name isn’t kept with this.", th: "ขอบคุณ คำตอบนี้ไม่เก็บชื่อคุณ" },
} satisfies Record<string, Say>;
export type TextKey = keyof typeof GUIDE_TEXT;

const KEY = "admin.howTo.language";
const listeners = new Set<() => void>();
let chosen: GuideLanguage | null | undefined;
function kept(): GuideLanguage | null {
  if (chosen === undefined) {
    chosen = null;
    try { const value = localStorage.getItem(KEY); if (value === "en" || value === "th") chosen = value; } catch { /* asked again next time */ }
  }
  return chosen;
}
const browsers = (): GuideLanguage => (navigator.languages?.some((language) => /^th\b/i.test(language)) ? "th" : "en");
const listen = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** The language the reader wants guides in: what they chose on this device, or else what their browser says. */
export function useGuideLanguage() {
  const language = useSyncExternalStore(listen, () => kept() ?? browsers(), () => "en" as const);
  const choose = useCallback((next: GuideLanguage) => {
    chosen = next;
    try { localStorage.setItem(KEY, next); } catch { /* this visit only */ }
    listeners.forEach((listener) => listener());
  }, []);
  return [language, choose] as const;
}

/** The language of the app's own screens, which the frame shows and buttons are named in. */
export const useScreenLanguage = (): GuideLanguage => (useLocale() === "th" ? "th" : "en");

/** The width of the phone screen in a card: small enough that its sentence and Next fit the window with it. */
export const PHONE_CARD = "max-w-[min(296px,max(236px,calc((100dvh-24rem)*0.573)))]";
