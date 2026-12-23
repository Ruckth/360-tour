import type { ReplyOutcome } from '../messaging/model';

/** Thai "check", but not "check in" or "check out" (เช็กอิน, เช็กเอาต์). */
const TH_CHECK = 'เช็[กค](?!\\s*(?:อิน|เอา))';
const TH_TEAM = '(?:ทีมงาน|ทีม|พนักงาน|เจ้าหน้าที่|เจ้าของ)';
/** Before a Thai verb these make it the guest's own action ("you can ask our team"), never a promise. */
const TH_GUEST_ACTS = '(?<!คุณ|ท่าน|ลูกค้า|กรุณา|สามารถ|ต้องการ|อยาก|ถ้า|หาก)';
/**
 * How every booking works, not something promised to this guest: "after the transfer our team checks it", "staff check
 * the villa before check-out", "the system checks live". Only these: "the team will check for you" is a promise.
 */
const TH_ROUTINE = new RegExp([
  String.raw`(?:(?:หลัง(?:จาก)?|เมื่อ)(?:คุณ|ท่าน|ลูกค้า|การ|ทำการ)*(?:โอน|ชำระ|จ่าย)|(?:ส่ง|แนบ|อัปโหลด)(?:สลิป|หลักฐาน)(?!มา))(?:(?!เมื่อ|ไม่|หาย|ปัญหา|ผิด|เกิน|ซ้ำ|แต่|มาแล้ว)[^.!?\n]){0,40}(?<!เดี๋ยว)${TH_TEAM}จะ(?:${TH_CHECK}|ตรวจสอบ)`,
  String.raw`(?<!เดี๋ยว)${TH_TEAM}จะ(?:${TH_CHECK}|ตรวจสอบ)(?=(?:ยอด|การโอน|การชำระ|สลิป|หลักฐาน)[^.!?\n]{0,20}ก่อนยืนยัน|(?:ห้อง|วิลล่า)[^.!?\n]{0,10}ก่อน(?:เช็[กค]เอา|คืน(?:เงิน)?มัดจำ))`,
  String.raw`ระบบจะ(?:${TH_CHECK}|ตรวจสอบ)`,
].join('|'), 'gu');

/** What the concierge will pass on; a new subject ("you can", "if", "and our staff") ends it. */
const TH_THINGS = String.raw`(?:(?!(?<!ของ)(?:คุณ|ท่าน)|กรุณา|สามารถ|ถ้า|หาก|และ${TH_TEAM})[^.!?\n])`;
/** A promise to ask or fetch a person, in the reply languages. "Please contact the host" is advice, not a promise. */
const STAFF_PROMISE = new RegExp([
  String.raw`\b(?:I['’]ll|we['’]ll|I will|we will|let me|let us)\s+(?:(?:just|first|quickly)\s+)?(?:ask|contact|confirm|connect|check|put you in touch)\b.{0,60}\b(?:staff|host|team|kitchen|owner|manager)\b`,
  String.raw`\b(?:I['’]ll|we['’]ll|I will|we will|let me)\s+(?:(?:let|tell|inform|notify)\s+(?:the|our|your)\s+(?:staff|host|team|kitchen|owner|manager)\b|(?:pass|forward|send)\s+(?:this|that|it|your\s+\w+)\s+(?:(?:on|along|over)\s+)?to\s+(?:the|our|your)\s+(?:staff|host|team|kitchen|owner|manager)\b)`,
  String.raw`${TH_GUEST_ACTS}(?:จะ|ขอ|เดี๋ยว)(?:(?!คุณ|ท่าน|กรุณา|ได้โดย|แนะนำ|ต้อง|เช็[กค]\s*(?:อิน|เอา))[^.!?\n]){0,12}(?:สอบถาม|ถาม|ติดต่อ|แจ้ง|ประสาน|ส่งต่อ|${TH_CHECK}|ตรวจสอบ)(?:${TH_THINGS}{0,15}|${TH_THINGS}{0,40}(?:ให้|กับ|ต่อ|ถึง|ไปยัง|ไปที่|แก่)(?:ทาง)?)(?:เจ้าของ|เจ้าหน้าที่|ทีมงาน|ทีม(?!งาน)|พนักงาน|โฮสต์|แอดมิน|ผู้จัดการ)(?!\s*ได้)`,
  String.raw`(?:호스트|담당자|직원|팀|사장님|오너|주인|매니저)(?:님|분)?(?:에게|께|한테|과|와|측에)[^.!?\n]{0,20}(?:문의|확인|전달|연결|연락|물어|여쭤|요청)(?:(?!면)[^.!?\n]){0,8}(?:겠|릴게|할게|볼게|드릴)`,
].join('|'), 'iu');
/** A promise to come back later, whoever does it. */
const FOLLOW_UP_PROMISE = /\b(?:I['’]ll|we['’]ll|I will|we will|let me|let us)\s+(?:(?:just|first|quickly)\s+)?(?:get back|update you)\b|(?:จะ|เดี๋ยว)[^.!?\n]{0,12}(?:แจ้ง|ติดต่อ|ตอบ)กลับ|다시\s*(?:연락|안내|알려)\s*(?:드리겠|드릴게|드릴)/iu;
/** A promise to look something up. */
const LOOK_UP_PROMISE = new RegExp([
  String.raw`\b(?:I['’]ll|we['’]ll|I will|we will|let me|let us)\s+(?:(?:just|first|quickly)\s+)?(?:check|investigate|look into)\b`,
  String.raw`${TH_GUEST_ACTS}(?:จะ|ขอ|เดี๋ยว)(?:ผม|ดิฉัน|เรา)?(?:จะ|ขอ)?(?:ลอง|รีบ|ช่วย)?(?:${TH_CHECK}|ตรวจสอบ(?!ได้)|หาข้อมูล)`,
  String.raw`(?:확인해|알아)\s*(?:보|드리)(?:겠|ㄹ게|고\s*(?:연락|안내))|(?:확인해|알아)\s*(?:볼게|드릴게)|확인하겠`,
].join('|'), 'iu');

/** The reply asks the guest for something, so a look-up can wait for their answer. */
const ASKS_GUEST = /[?？]|\b(?:share|send|tell\s+me|let\s+me\s+know|provide|give\s+me|which|what)\b|แจ้ง|บอก|ขอทราบ|ระบุ|알려|말씀|보내/iu;

/** Generated prose needs an explicit outcome; missing evidence must never finish staff work. */
export function conciergeReplyOutcome(response: string, model: string): {
  response: string;
  outcome: ReplyOutcome;
} {
  const answered = response.includes("[[ANSWERED]]");
  const awaitingGuest = response.includes("[[AWAITING_GUEST]]");
  const promises = response.replace(TH_ROUTINE, ' ');
  const needsStaff = model === "unknown_fallback" || model === "tool_fallback" ||
    response.includes("[[NEEDS_STAFF]]") || STAFF_PROMISE.test(promises) || FOLLOW_UP_PROMISE.test(response) ||
    // "Share your dates and I'll check" waits for the guest; without the marker it is a promise nobody keeps.
    (LOOK_UP_PROMISE.test(promises) && !(awaitingGuest && ASKS_GUEST.test(response)));
  // Local policy/fallback replies are authored by the application, not inferred model intent.
  const deterministic = model === "guardrail" || model === "fallback";
  const outcome: ReplyOutcome = needsStaff || (!deterministic && !answered && !awaitingGuest)
    ? "needs_staff"
    : awaitingGuest || (deterministic && /[?？]\s*$/.test(response))
      ? "awaiting_guest"
      : "answered";
  return {
    response: response.replace(/\[\[(?:NEEDS_STAFF|AWAITING_GUEST|ANSWERED)\]\]/g, "").trim(),
    outcome,
  };
}
