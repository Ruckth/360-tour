import { describe, expect, it } from "vitest";
import { getChatActionCard, resolveChatActionHint } from "@/lib/chat/action-card";

/** What a guest sends, and what the website draws under the answer. */
const card = (question: string, answer = "") => {
  const hint = resolveChatActionHint({ latestUserMessage: question }) ?? "none";
  return [hint, getChatActionCard({ latestUserMessage: question, latestAssistantMessage: answer, actionHint: hint }).type];
};

/** Per language: the check-out time, a massage to book, and money back. */
const SIMPLE: Record<string, [string, string, string]> = {
  en: ["What time is check out?", "Can I book a massage tomorrow", "Can I get a refund on my booking?"],
  th: ["เช็คเอาท์กี่โมง", "อยากจองนวด", "ขอคืนเงินการจองได้ไหม"],
  de: ["Wann ist Check-out?", "Kann ich morgen eine Massage buchen (book)?", "Bekomme ich für meine Booking eine Rückerstattung?"],
  es: ["¿A qué hora es el check out?", "¿Puedo reservar (book) un masaje mañana?", "¿Me devuelven el dinero del booking?"],
  fr: ["À quelle heure est le check-out ?", "Puis-je réserver (book) un massage demain ?", "Puis-je être remboursé de mon booking ?"],
  hi: ["check out कितने बजे है?", "कल मसाज book कर सकते हैं?", "booking का पैसा वापस मिलेगा?"],
  it: ["A che ora è il check-out?", "Posso prenotare (book) un massaggio domani?", "Posso avere il rimborso del booking?"],
  ja: ["check outは何時ですか？", "明日マッサージをbookできますか？", "bookingの返金はできますか？"],
  ko: ["check out은 몇 시예요?", "내일 마사지 book 할 수 있나요?", "booking 환불 되나요?"],
  ru: ["Во сколько check out?", "Можно book массаж на завтра?", "Вернут ли деньги за booking?"],
  "zh-CN": ["check out是几点？", "明天可以book按摩吗？", "booking可以退款吗？"],
};

describe("villa card on the website (A04: 145)", () => {
  it.each(Object.entries(SIMPLE))("answers simple questions without the villa form: %s", (_, questions) => {
    for (const question of questions) expect([question, ...card(question, "Sure. Check out is at 11:00.")]).toEqual([question, "none", "none"]);
  });

  it.each([
    "Can I book the villa?", "Is it available next week?", "I want to reserve Tideglass Pool Residence", "อยากจองวิลล่า", "วิลล่ายังว่างไหม",
    "ขอจอง 2 คืน", "Tideglass 30 October to 3 November", "Check in 30 October, check out 3 November 2026",
  ])("still offers it for a stay: %s", (question) => {
    expect(card(question)).toEqual(["booking", "booking"]);
  });

  it("does not read a book inside another word", () => {
    expect(card("Do you have a Facebook page?")).toEqual(["none", "none"]);
  });
});
