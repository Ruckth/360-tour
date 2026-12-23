export { chatCouponSummary, unverifiedCouponReply } from './conciergeCopy';
/** Deterministic coupon wording for tool replies; prices never come from model prose. */


const COUPON_WORDS = String.raw`(?:coupon|(?:promo(?:tion)?|discount)\s*code|voucher)s?`;
const COUPON = new RegExp(String.raw`\b(?:${COUPON_WORDS}|code\s*promo|codice\s*(?:sconto|promozionale))\b|คูปอง|โค้ด|쿠폰|优惠码|優惠碼|クーポン|Gutschein|cupón|купон|промокод|कूपन`, 'iu');
/** "โค้ด" alone is also the Wi-Fi, door or QR code. */
const OTHER_CODE_TH = /โค้ด(?=\s*(?:ของ|สำหรับ)?\s*(?:ไวไฟ|wi-?fi|อินเทอร์เน็ต|เน็ต|ประตู|เปิดประตู|เข้า(?:บ้าน|วิลล่า|ห้อง|ที่พัก)|กุญแจ|ล็อก|คิวอาร์))|(?:คิวอาร์|qr|บาร์)\s*โค้ด/giu;
const WITHOUT_COUPON = new RegExp(String.raw`\bwithout\s+(?:using\s+)?(?:an?\s+|any\s+|the\s+|your\s+)?${COUPON_WORDS}\b|(?:ไม่|โดยไม่)(?:ใช้|ได้ใช้)\s*(?:คูปอง|โค้ด)|쿠폰\s*(?:없이|미적용|을?\s*(?:쓰지|사용하지)\s*않)`, 'giu');
const NO_COUPON = new RegExp(String.raw`\b(?:don['’]?t|do\s+not)\s+have\s+(?:an?\s+|any\s+)?${COUPON_WORDS}\b|\bno\s+${COUPON_WORDS}\b|ไม่มี\s*(?:คูปอง|โค้ด)|쿠폰(?:이|은|도)?\s*(?:없어요|없습니다|없는데|없고)`, 'giu');

export function mentionsCoupon(content: string) {
  return COUPON.test(content.replace(OTHER_CODE_TH, ' ').replace(WITHOUT_COUPON, ' '));
}

/** The guest wants a coupon used or found; "the price without a coupon" and the Wi-Fi code are other questions. */
export function asksAboutCoupon(message: string) {
  return mentionsCoupon(message.replace(NO_COUPON, ' '));
}

const TAX_OR_DEPOSIT = String.raw`(?:VAT|tax(?:es)?|service\s+charge|deposit|refund(?:able|ed)?|ภาษี|ค่าบริการ|มัดจำ|부가세|세금|봉사료|보증금|예약금)`;
const BEFORE_PERCENT = new RegExp(String.raw`${TAX_OR_DEPOSIT}[\s(:]*(?:(?:of|is|at)\s*)?$`, 'iu');
/** The tax word comes straight after ("7% VAT", "30% non-refundable deposit"), so "20% less including tax" stays an offer. */
const AFTER_PERCENT = new RegExp(String.raw`^\s*\)?\s*(?:(?:non-?\s?refundable|government|local|hotel|Thai|advance|upfront|booking)\s+){0,2}${TAX_OR_DEPOSIT}`, 'iu');
const CHEAPER = String.raw`\s*(?:off|discount|less|cheaper|lower|below|savings?)\b`;

export type DirectOfferEvidence = { percents: Set<number>; savings: Set<number> };

/** Only successful pricing tools can justify numeric direct-offer claims in model prose. */
export function rememberDirectOffer(name: string, result: Record<string, unknown>, evidence: DirectOfferEvidence) {
  if (!['calculate_price', 'check_availability', 'get_property_details', 'list_properties', 'find_available_villas'].includes(name)) return;
  const numbers = (row: Record<string, unknown>) => {
    if (typeof row.discountPercent === 'number') evidence.percents.add(row.discountPercent);
    if (typeof row.discountAmount === 'number') evidence.savings.add(row.discountAmount);
    if (typeof row.maxSavings === 'number') evidence.savings.add(row.maxSavings);
    const nights = typeof row.nights === 'number' ? row.nights : 1;
    const listed = typeof row.listedTotal === 'number' ? row.listedTotal : typeof row.pricePerNight === 'number' ? row.pricePerNight * nights : undefined;
    const direct = typeof row.directTotal === 'number' ? row.directTotal : typeof row.totalDirect === 'number' ? row.totalDirect : row.directPrice;
    if (listed && typeof direct === 'number') {
      evidence.savings.add(listed - direct);
      evidence.percents.add(Math.round((listed - direct) / listed * 100 * 100) / 100);
    }
  };
  numbers(result);
  if (Array.isArray(result.properties)) for (const row of result.properties) {
    if (row && typeof row === 'object' && !Array.isArray(row)) numbers(row as Record<string, unknown>);
  }
}

/** Coupon proposals short-circuit to owned replies. Any remaining code instruction is unverified. */
export function hasUnverifiedOfferClaim(message: string, content: string, evidence: DirectOfferEvidence) {
  const promotionContext = /\b(?:deals?|discounts?|offers?|promos?|promotions?|savings?)\b|ส่วนลด|โปรโมชัน|할인/iu.test(message);
  const redemptionContext = /\b(?:checkout|redeem|discount|off|saving|save)\b|ชำระเงิน|ส่วนลด|할인/iu.test(content);
  const codeInstructions = /\b(?:use|enter|apply|redeem|type)\s+(?:(?:the|code)\s+)*["'`“”]?([a-z0-9][a-z0-9-]{2,31})(?![a-z0-9-])/giu;
  const ordinary = new Set(['THE', 'OUR', 'YOUR', 'WEBSITE', 'BOOKING', 'DIRECT', 'ONLINE', 'LINE', 'WHATSAPP', 'FACEBOOK', 'THB', 'USD']);
  for (const match of content.matchAll(codeInstructions)) {
    const raw = match[1];
    if (!ordinary.has(raw.toUpperCase()) && (promotionContext || redemptionContext)
      && (raw === raw.toUpperCase() || /\d/u.test(raw) || /\bcheckout\b/iu.test(content))) return true;
  }
  const discountContext = /\b(?:off|discounts?|save|saves|saving|savings|deal|offer|promotion)\b|ส่วนลด|ประหยัด|ลดราคา|할인/iu.test(content) || new RegExp(String.raw`(?:%|percent)${CHEAPER}`, 'iu').test(content);
  if (!discountContext) return false;
  if (!evidence.percents.size && !evidence.savings.size
    && /\b(?:we\s+(?:have|offer)|you\s+(?:get|receive)|enjoy|exclusive|special)\b[^.!?]{0,60}\b(?:deals?|discounts?|offers?|promotions?)\b|\b(?:deals?|discounts?|offers?)\s+(?:(?:are|is)\s+)?available\b/iu.test(content)) return true;
  for (const match of content.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|percent\b)/giu)) {
    const before = content.slice(Math.max(0, match.index - 30), match.index), after = content.slice(match.index + match[0].length, match.index + match[0].length + 60);
    // "7% VAT" and "a 30% deposit" are not offers.
    if (AFTER_PERCENT.test(after) || (BEFORE_PERCENT.test(before) && !new RegExp(`^${CHEAPER}`, 'iu').test(after))) continue;
    if (!evidence.percents.has(Number(match[1]))) return true;
  }
  for (const match of content.matchAll(/\b(?:save|saves|saving|savings|discount)\s*(?:(?:up to|of|is|about|at least)\s*)?(?:฿\s*|THB\s*|USD\s*|\$\s*)?(\d[\d,]*(?:\.\d+)?)/giu)) {
    if (/^\s*(?:%|percent\b)/iu.test(content.slice(match.index! + match[0].length))) continue;
    if (!evidence.savings.has(Number(match[1].replaceAll(',', '')))) return true;
  }
  for (const match of content.matchAll(/(?:฿\s*|THB\s*|\$\s*)(\d[\d,]*(?:\.\d+)?)\s*(?:off|discount)/giu)) {
    if (!evidence.savings.has(Number(match[1].replaceAll(',', '')))) return true;
  }
  return false;
}
