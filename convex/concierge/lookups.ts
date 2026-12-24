import type { Doc } from '../_generated/dataModel';
import { asksAboutCoupon } from '../shared/chatCouponCopy';
import { isCancellationRequest, isGuestConfirmation } from '../shared/guestIntent';
import { guestStayDates } from '../shared/guestStayDates';
import { resortTodayIso } from '../shared/time';

/**
 * Look up first: the read tools the concierge would call anyway, run before it is asked, so the usual
 * dates, price and villa questions need one AI round instead of two. Only when the guest's words are
 * clear. The concierge sees each call and its arguments, and may still look again.
 */
export type Lookup = { name: 'check_availability' | 'find_available_villas' | 'get_property_details' | 'calculate_price' | 'list_properties' | 'list_services'; args: Record<string, unknown> };

type Villa = Pick<Doc<'properties'>, 'slug' | 'name'>;
type HistoryLine = { role: 'user' | 'assistant'; content: string };

const MAX_LOOKUPS = 3;

/** How Thai and Korean guests write the usual words of a villa's English name. */
const SPOKEN: Record<string, string> = {
  pool: 'พูล|풀', villa: 'วิลล่?า|빌라', garden: 'การ์?เด้?น|가든', suite: 'สวี[ทต]|스위트', ocean: 'โอเชี่?ยน|오션', sea: 'ซี|씨', beach: 'บีช|비치', view: 'วิว|뷰',
  sunset: 'ซันเซ็?[ตท]|선셋', family: 'แฟมิลี่?|패밀리', house: 'เฮ้?าส์|하우스', royal: 'รอยัล|로얄', hill: 'ฮิลล?์?|힐', palm: 'ปาล์ม|팜',
};
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function namePattern(name: string) {
  const words = name.normalize('NFKC').toLowerCase().split(/[\s-]+/u).filter(Boolean);
  return words.length ? new RegExp(`(?<![\\p{Script=Latin}\\p{N}])${words.map(word => `(?:${escape(word)}${SPOKEN[word] ? `|${SPOKEN[word]}` : ''})`).join('[\\s-]*')}(?![\\p{Script=Latin}\\p{N}])`, 'giu') : null;
}

/** Villas a text names; a longer name wins over a shorter one inside it ("Grand Pool Villa" is not also "Pool Villa"). */
export function namedVillas<V extends Villa>(text: string, properties: V[]): V[] {
  let rest = text.normalize('NFKC');
  return [...properties].sort((a, b) => b.name.length - a.name.length).filter(villa => {
    const pattern = namePattern(villa.name);
    const found = pattern?.test(rest) ?? false;
    if (found) rest = rest.replace(pattern!, ' ');
    return found;
  });
}

/** The villa the talk is about: the newest line naming exactly one, else the page being viewed. */
function referencedVilla(history: HistoryLine[], properties: Villa[], pageSlug?: string) {
  for (const line of [...history].reverse()) {
    const named = namedVillas(line.content, properties);
    if (named.length) return named.length === 1 ? named[0] : undefined;
  }
  return properties.find(villa => villa.slug === pageSlug);
}

const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const amount = (value: string) => NUMBER_WORDS[value.toLowerCase()] ?? Number(value);
const NUMBER = String.raw`(?<!\d|(?!\p{Script=Han})\p{L})(\d{1,2}|two|three|four|five|six|one|an?)\s*`;
const ADULTS_ASIAN = 'ผู้ใหญ่|성인|어른|大人|成人', CHILDREN_ASIAN = 'เด็ก|아이|어린이|子供|子ども|孩子|小孩|小朋友|儿童|宝宝|婴儿|소아|유아|아기|赤ちゃん|幼児|ทารก';
const ADULTS = String.raw`adults?(?!\p{L})|${ADULTS_ASIAN}`, CHILDREN = String.raw`(?:child(?:ren)?|kids?|bab(?:y|ies)|infants?|toddlers?|teen(?:ager)?s?)(?!\p{L})|${CHILDREN_ASIAN}`;
/** "2 adults", "2个大人", and below "ผู้ใหญ่ 2 คน". */
const COUNT_FIRST = new RegExp(`${NUMBER}(?:[个個名位]\\s*)?(?:(${ADULTS})|${CHILDREN})`, 'giu');
/** "เด็ก 5 ขวบ", "아이 5살": a child's age, not how many. */
const AGE = /\d\s*(?:ขวบ|ปี|살|세|歳|才|岁|歲)/u;
const COUNT_LAST = new RegExp(String.raw`(?:(${ADULTS_ASIAN})|${CHILDREN_ASIAN})\s*(\d{1,2})(?!\d|\s*[个個])\s*(?:คน|ท่าน|명|人|名|位)?`, 'giu');
const TOTAL = new RegExp(String.raw`${NUMBER}(?:(?:guests?|people|persons?|pax)(?!\p{L})|คน|ท่าน|명|인(?!\p{L})|位|人|名)`, 'giu');
const PEOPLE = new RegExp(`${ADULTS}|${CHILDREN}`, 'iu');
/** "2 adults and my parents": more people may follow, in words we do not know. */
const AND_MORE = /⁂\s*(?:이?랑|하고|와|과|및|和|与|跟|带|と|และ|กับ|\+|&|(?:and|with|plus)\b)(?!\s*⁂)/iu;
const PARTY = /\bfor\s+(\d{1,2}|two|three|four|five|six)\b(?!\s*(?:-|–|nights?|days?|weeks?|hours?|minutes?|am|pm|:|th|st|nd|rd|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/iu;

/** The party size, only when the message says it clearly: a total, or adults with any children added up. */
export function guestCount(text: string) {
  const words = text.normalize('NFC');
  const countLast = [...words.matchAll(COUNT_LAST)], countFirst = [...words.matchAll(COUNT_FIRST)];
  const last = countLast.length > 0 && countLast.length >= countFirst.length;
  if (last && AGE.test(words)) return undefined;
  const groups = last ? countLast.map(match => ({ adults: Boolean(match[1]), count: Number(match[2]) }))
    : countFirst.map(match => ({ adults: Boolean(match[2]), count: amount(match[1]) }));
  const others = words.replace(last ? COUNT_LAST : COUNT_FIRST, ' ⁂ ');
  // "2个大人一个孩子": someone whose number was not read, so the sum would leave them out.
  if (groups.length && (PEOPLE.test(others) || AND_MORE.test(others))) return undefined;
  const totals = new Set([...others.matchAll(TOTAL)].map(match => amount(match[1])));
  const sum = groups.reduce((all, group) => all + group.count, 0);
  let size: number | undefined;
  if (totals.size === 1) [size] = totals;
  else if (!totals.size && groups.some(group => group.adults)) size = sum;
  else if (!totals.size && !groups.length) size = amount(PARTY.exec(words)?.[1] ?? '0');
  // A total smaller than its parts, or children beside "2 people", could mean either.
  if (!size || size > 50 || size < sum || (totals.size && groups.length && !groups.some(group => group.adults))) return undefined;
  return size;
}

const SERVICE = /\b(?:services?|massages?|spa|yoga|transfers?|airport|pick-?up|taxi|chef|dinner|breakfast|lunch|boat|cooking\s+class|activit(?:y|ies))\b|บริการ|นวด|สปา|โยคะ|รถรับ|สนามบิน|เชฟ|อาหาร|กิจกรรม|서비스|마사지|스파|요가|공항|픽업|셰프|식사|조식/iu;
const PRICE = /\b(?:how\s+much|price|prices|pricing|cost|costs|rate|rates)\b|ราคา|เท่าไ(?:หร่|ร)|กี่บาท|얼마|가격|요금|多少钱|价格|いくら|料金/iu;
const AVAILABLE = /\b(?:available|availability|free|vacant|open)\b|ว่าง|เต็มไหม|가능|비어|예약\s*(?:할\s*수|되)|有空|空室|空い/iu;
const VILLAS_IN_GENERAL = /\b(?:which|what|any|all|other|another|your|show|list|compare|recommend\w*|suggest\w*)\b[^.?!]{0,30}\b(?:villas?|rooms?|places?|options?|accommodations?)\b|\b(?:villas?|rooms?)\s+(?:are|do\s+you\s+have)\b|วิลล่า(?:ไหน|อะไร|ทั้งหมด|อื่น)|(?:มี|แนะนำ)(?:วิลล่า|ห้อง|ที่พัก)|(?:ห้อง|ที่พัก)(?:ไหน|อะไร)|(?:어떤|어느|모든|다른)\s*(?:빌라|방|숙소|객실)|(?:빌라|숙소|객실)\s*(?:추천|목록|종류)|哪(?:个|些|栋)(?:别墅|房)|どのヴィラ/iu;
const SERVICES_IN_GENERAL = /\b(?:what|which|any|your|show|list)\b[^.?!]{0,20}\b(?:services?|activities)\b(?!\s+(?:charge|fee))|มีบริการ(?:อะไร|อื่น|ไหน)|บริการ(?:อะไร|ทั้งหมด)|(?:어떤|무슨)\s*(?:서비스|액티비티)/iu;
const BOOK = /\b(?:book|reserve)\b|จอง|예약/iu;
const ASKS = /[?？]|\b(?:can|could|is|are|do|does|how|what|which|may)\b|ไหม|มั้ย|หรือ(?:เปล่า|ยัง)|เท่าไ|나요|까요|가요|吗|か[。？]?$/iu;
/** A booking the guest already has is looked up by get_my_bookings, never as new dates. */
const OWN_BOOKING = /\bmy\s+(?:\w+\s+)?(?:booking|reservation|stay|appointment)\b|\breschedul|\bmove\b|\bchange\b[^.?!]{0,30}\b(?:dates?|booking|time)\b|การจองของ|เลื่อน|เปลี่ยนวัน|제\s*예약|내\s*예약|예약[^.?!]{0,15}변경/iu;
const FOLLOW_UP = /\b(?:what|how)\s+about\b|\band\s+(?:the|for)\b|\binstead\b|แล้ว.{0,30}(?:ล่ะ|ละ|ไหม)|ล่ะ|(?:은|는)요|그럼|那.{0,20}呢/iu;
const NIGHTS_ONLY = /(?<!\d)(\d{1,2})\s*(?:nights?|คืน|박|晚|泊)/iu;

export function planLookups(input: { message: string; history: HistoryLine[]; properties: Villa[]; pageSlug?: string; isMessaging: boolean; today?: string }): Lookup[] {
  const { message, properties, isMessaging } = input;
  const today = input.today ?? resortTodayIso();
  // Coupons have their own quote; a yes, a cancellation and an existing booking are not new questions.
  if (!properties.length || message.length > 1_000 || asksAboutCoupon(message) || isGuestConfirmation(message) || isCancellationRequest(message) || OWN_BOOKING.test(message)) return [];
  const last = input.history[input.history.length - 1];
  const earlier = last?.role === 'user' && message.includes(last.content) ? input.history.slice(0, -1) : input.history;
  const named = namedVillas(message, properties);
  const aboutService = SERVICE.test(message);
  const priced = PRICE.test(message);
  if (aboutService && !named.length) {
    return SERVICES_IN_GENERAL.test(message) && !priced ? [{ name: 'list_services', args: {} }] : [];
  }

  let dates = guestStayDates(message, today);
  if (!dates && named.length === 1 && message.length <= 80 && FOLLOW_UP.test(message)) {
    // "What about Garden Suite?" keeps the dates of the guest's previous question.
    for (const line of [...earlier].reverse()) {
      if (line.role === 'user' && (dates = guestStayDates(line.content, today))) break;
    }
  }
  if (dates) {
    if (aboutService && !AVAILABLE.test(message) && !priced) return [];
    // "Book Pool Villa 10–12 January for 2" goes straight to prepare_booking, which checks the dates itself.
    if (isMessaging && BOOK.test(message) && !ASKS.test(message)) return [];
    const stay = dates;
    const guests = guestCount(message);
    if (named.length) return named.slice(0, MAX_LOOKUPS).map(villa => ({ name: 'check_availability', args: { propertySlug: villa.slug, ...stay } }));
    const villa = VILLAS_IN_GENERAL.test(message) ? undefined : referencedVilla(earlier, properties, input.pageSlug);
    return villa ? [{ name: 'check_availability', args: { propertySlug: villa.slug, ...stay } }]
      : [{ name: 'find_available_villas', args: { ...stay, ...(guests ? { guests } : {}) } }];
  }

  if (named.length > 1) return [];
  const villa = named[0] ?? (priced && !VILLAS_IN_GENERAL.test(message) ? referencedVilla(earlier, properties, input.pageSlug) : undefined);
  if (villa) {
    if (aboutService || (BOOK.test(message) && !ASKS.test(message))) return [];
    const nights = priced ? Number(NIGHTS_ONLY.exec(message)?.[1] ?? 0) : 0;
    return nights > 0 ? [{ name: 'calculate_price', args: { propertySlug: villa.slug, nights } }] : [{ name: 'get_property_details', args: { propertySlug: villa.slug } }];
  }
  return VILLAS_IN_GENERAL.test(message) ? [{ name: 'list_properties', args: {} }] : [];
}
