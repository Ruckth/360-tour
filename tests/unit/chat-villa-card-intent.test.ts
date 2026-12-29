import { describe, expect, it } from "vitest";
import { getChatActionCard, resolveChatActionHint } from "@/lib/chat/action-card";

/** What a guest sends, and what the website draws under the answer. */
const card = (question: string, answer = "") => {
  const hint = resolveChatActionHint({ latestUserMessage: question }) ?? "none";
  return [hint, getChatActionCard({ latestUserMessage: question, latestAssistantMessage: answer, actionHint: hint }).type];
};

/** Per language: the check-out time, a massage to book, and money back for a stay. No English crutches. */
const SIMPLE: Record<string, [string, string, string]> = {
  en: ["What time is check out?", "Can I book a massage tomorrow", "Can I get a refund on my booking?"],
  th: ["เช็คเอาท์กี่โมง", "อยากจองนวด", "ขอคืนเงินการจองได้ไหม"],
  de: ["Wann ist Check-out?", "Kann ich morgen eine Massage im Zimmer buchen?", "Ich möchte meine Villa-Buchung stornieren"],
  es: ["¿A qué hora es el check out?", "¿Puedo reservar un masaje en la habitación?", "Quiero cancelar la reserva de la villa"],
  fr: ["À quelle heure est le check-out ?", "Puis-je réserver un massage dans la chambre ?", "Je veux annuler ma réservation de villa"],
  hi: ["चेक-आउट कितने बजे है?", "क्या कमरे में मसाज बुक कर सकते हैं?", "विला बुकिंग रद्द करनी है"],
  it: ["A che ora è il check-out?", "Posso prenotare un massaggio in camera?", "Voglio annullare la prenotazione della villa"],
  ja: ["チェックアウトは何時ですか？", "部屋でマッサージを予約できますか？", "ヴィラの予約をキャンセルしたい"],
  ko: ["체크아웃은 몇 시예요?", "방에서 마사지 예약할 수 있나요?", "빌라 예약 취소하고 싶어요"],
  ru: ["Во сколько выезд?", "Можно забронировать массаж в номер?", "Хочу отменить бронь виллы"],
  "zh-CN": ["几点退房？", "可以在房间预订按摩吗？", "我想取消别墅预订"],
};

/** Per language: a villa, a villa and a massage, a villa and a question about cancelling. */
const WANTS: Record<string, [string, string, string]> = {
  en: ["I want to book a villa", "I want to book a villa for 2 nights and a massage", "I'd like to reserve a villa. What is the cancellation policy?"],
  th: ["อยากจองวิลล่า", "จองวิลล่า 2 คืน พร้อมนวด", "จองวิลล่าได้ไหม ยกเลิกได้ไหม"],
  de: ["Ich möchte eine Villa buchen", "Ich möchte eine Massage und eine Villa buchen", "Ich möchte eine Villa buchen. Kann ich stornieren?"],
  es: ["Quiero reservar una villa", "Quiero reservar una villa con masaje", "Quiero reservar una villa. ¿Puedo cancelar?"],
  fr: ["Je veux réserver une villa", "Je veux réserver une villa avec un massage", "Je veux réserver une villa. Puis-je annuler ?"],
  hi: ["मुझे विला बुक करना है", "विला बुक करना है और मसाज भी", "मुझे विला बुक करना है। क्या रद्द कर सकते हैं?"],
  it: ["Voglio prenotare una villa", "Voglio prenotare una villa con massaggio", "Voglio prenotare una villa. Posso annullare?"],
  ja: ["ヴィラを予約したい", "ヴィラを予約してマッサージもお願いします", "ヴィラを予約したいです。キャンセルできますか？"],
  ko: ["빌라 예약하고 싶어요", "빌라 예약하고 마사지도 받고 싶어요", "빌라 예약하고 싶어요. 취소할 수 있나요?"],
  ru: ["Хочу забронировать виллу", "Хочу забронировать виллу и массаж", "Хочу забронировать виллу. Можно отменить?"],
  "zh-CN": ["我想预订别墅", "我想预订别墅和按摩", "我想预订别墅。可以取消吗？"],
};

describe("villa card on the website (A04: 145)", () => {
  it.each(Object.entries(SIMPLE))("answers simple questions without the villa form: %s", (_, questions) => {
    for (const question of questions) expect([question, ...card(question, "Sure. Check out is at 11:00.")]).toEqual([question, "none", "none"]);
  });

  it.each(Object.entries(WANTS))("offers it to a guest who asks for a villa, whatever else they mention: %s", (_, questions) => {
    for (const question of questions) expect([question, ...card(question, "Sure.")]).toEqual([question, "booking", "booking"]);
  });

  it.each([
    "Can I book a villa with airport transfer?", "Book a villa next weekend, is there a spa?", "Is a villa available this weekend? We also want yoga",
    "Can I book a room for tonight? What time is check in?", "Can I book the pool villa with a dining table for 6?", "Can I book a massage and a villa?",
    "Can I book a villa with free cancellation?", "Do you have rooms on 13-15 Nov?", "ว่างวันที่ 13 ไหม มีรถรับส่งไหม", "สองคืน อยากพัก",
  ])("offers it beside another subject: %s", (question) => {
    expect(card(question)).toEqual(["booking", "booking"]);
  });

  it.each([
    "Is parking available?", "Can I book a scooter?", "Can I reserve dinner?", "Book a boat trip", "Is wifi available in the villa?", "Is late checkout available?",
    "Can I book a taxi from the villa?", "วันที่ 13 สปาเปิดไหม", "สปาว่างวันที่ 13 ไหม", "จองทัวร์เกาะ", "Is breakfast available in my room?",
  ])("draws none for something else: %s", (question) => {
    expect(card(question)).toEqual(["none", "none"]);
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
