/**
 * The stay dates a guest wrote, only when they are clear: one range, or one arrival day plus nights.
 * Anything else ("around New Year", two ranges, 10/1–12/1) returns null and is left to the concierge,
 * so a wrong guess never becomes the dates a price is quoted for.
 */
import { addDaysIso, isIsoDate, nightsBetween } from './dates';
import { resortTodayIso } from './time';

type GuestStayDates = { checkIn: string; checkOut: string };

const MAX_LOOKUP_NIGHTS = 60;

/** Month words of the chat languages, as prefixes where the endings vary. */
const MONTHS: string[] = [
	'jan(?:uary|uar|vier)?|ene(?:ro)?|gen(?:naio)?|янв(?:аря|арь)?|มกราคม|มกรา|ม\\.\\s?ค\\.?',
	'feb(?:ruary|ruar|rero|braio)?|f[ée]vr(?:ier)?|февр?(?:аля|аль)?|กุมภาพันธ์|กุมภา|ก\\.\\s?พ\\.?',
	'mar(?:ch|zo)?|mars|märz|марта?|มีนาคม|มีนา|มี\\.\\s?ค\\.?',
	'apr(?:il|ile)?|avr(?:il)?|abr(?:il)?|апр(?:еля|ель)?|เมษายน|เมษา|เม\\.\\s?ย\\.?',
	'may|mai|mayo|mag(?:gio)?|ма[яй]|พฤษภาคม|พฤษภา|พ\\.\\s?ค\\.?',
	'june?|juin|juni|junio|giu(?:gno)?|июн[яь]?|มิถุนายน|มิถุนา|มิ\\.\\s?ย\\.?',
	'july?|juil(?:let)?|juli|julio|lug(?:lio)?|июл[яь]?|กรกฎาคม|กรกฎา|ก\\.\\s?ค\\.?',
	'aug(?:ust)?|ao[ûu]t|ago(?:sto)?|авг(?:уста?)?|สิงหาคม|สิงหา|ส\\.\\s?ค\\.?',
	'sept?(?:ember|embre|tiembre)?|set(?:tembre)?|сент?(?:ября|ябрь)?|กันยายน|กันยา|ก\\.\\s?ย\\.?',
	'oct(?:ober|obre|ubre)?|okt(?:ober)?|ott(?:obre)?|окт(?:ября|ябрь)?|ตุลาคม|ตุลา|ต\\.\\s?ค\\.?',
	'nov(?:ember|embre|iembre)?|ноя(?:бря|брь)?|พฤศจิกายน|พฤศจิกา|พ\\.\\s?ย\\.?',
	'd[ée]c(?:ember|embre)?|dez(?:ember)?|dic(?:iembre|embre)?|дек(?:абря|абрь)?|ธันวาคม|ธันวา|ธ\\.\\s?ค\\.?',
];
const MONTH = `(?:${MONTHS.map(words => `(?:${words})`).join('|')})(?![\\p{Script=Latin}\\p{Script=Cyrillic}])\\.?`;
const MONTH_TESTS = MONTHS.map(words => new RegExp(`^(?:${words})\\.?$`, 'iu'));
const DAY = '(?<!\\d)(\\d{1,2})(?:st|nd|rd|th|er|º|°)?(?!\\d)\\.?';
const YEAR = '(?:\\s*,?\\s*(?:de\\s+|พ\\.?ศ\\.?\\s*|ค\\.?ศ\\.?\\s*)?(\\d{4}))?(?!\\d)';
const TO = '\\s*,?\\s*(?:-|–|—|~|〜|～|to|till?|until|through|and|through\\s+to|au|al|a|bis|bis\\s+zum|по|до|ถึง(?:วันที่)?|จนถึง|부터|에서|到|至|から)\\s*(?:the\\s+|le\\s+|el\\s+|il\\s+|den\\s+|วันที่\\s*)?';
const OF = '\\s*(?:of\\s+|de\\s+|เดือน\\s*)?';
const NIGHTS = /(?<!\d)(\d{1,2})\s*(?:nights?|nuits?|nächte|nacht|noches?|notti|notte|ноч[иьей]+|คืน|박|晚|泊|रात(?:ें)?)/iu;
/** Written out, a length only rules a range out: "two, maybe three nights" and "สองสามคืน" are too loose to look up. */
const NIGHT_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, 'a couple of': 2, หนึ่ง: 1, สอง: 2, สาม: 3, สี่: 4, ห้า: 5 };
/** Any other "night" beside a range may be a shorter stay inside it; a price per night is not. */
const A_NIGHT = /(?<!(?:\b(?:per|each|every|par|pro|por|la|al|за|di)|每)\s*|\ba\s+(?=nights?\b(?!\s+or\b)))(?:\bnights?\b|\bnuits?\b|(?<!\p{L})nächte|\bnacht\b|\bnoches?\b|\bnott[ei]\b|(?<!\p{L})ноч[иьей]+|คืน(?!ละ|เงิน|มัดจำ)|(?<!숙)박(?=[\s에을이만씩?.,!]|$)|晚(?!上|餐|饭|安)|泊(?!ま)|रात)/iu;
const NIGHTS_IN_WORDS = /(\b(?:one|two|three|four|five|six|seven|a couple of)|หนึ่ง|สอง|สาม|สี่|ห้า)\s*(?:nights?|คืน(?!ละ))/iu;
const CJK_MONTH = '(?<!\\d)(\\d{1,2})\\s*(?:월|月)\\s*';
const CJK_DAY = '(\\d{1,2})(?!\\d|\\s*(?:박|晚|泊|夜|명|人|名|[일日]\\s*(?:間|间|간|동안)))\\s*(?:일|日|号|號)?';

/** Weekday names and "check-in" words sit inside a range ("Fri 10 – Sun 12 January") without changing it. */
const FILLER = /\b(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\b[,.]?|(?:วัน)?(?:จันทร์|อังคาร|พุธ|พฤหัส(?:บดี)?|ศุกร์|เสาร์|อาทิตย์)(?:ที่)?|[월화수목금토일]요일|\(\s*[월화수목금토일月火水木金土日]\s*\)|\b(?:check(?:ing)?[ -]?in|arriv(?:e|ing|al))\b(?:\s+(?:is|on))?:?|เช็[กค]อิน|체크인/giu;
const LEAVING = /(?:\b(?:and|to|until|then)\s+)?\b(?:check(?:ing)?[ -]?out|leav(?:e|ing)|depart(?:ing|ure)?)\b(?:\s+(?:is|on))?:?|(?:และ|ถึง)?\s*เช็[กค]เอา(?:ต์|ท์)/giu;

/** One day beside any of these is not the arrival day, or not surely. */
const NOT_ARRIVAL = /(?<!\p{L})(?:until|till|before|after|by|around|hasta|antes|después|jusqu\p{L}*|avant|après|bis|vor|nach|prima|dopo|entro|до|после|out(?!\s+(?:to|of))|ending|fly(?:ing)?\s+(?:home|out|back)|return(?:ing)?|(?:going|go|back)\s+home|last|retour|rückflug|regreso|ritorno|вылет\p{L}*|départ|abreise|abfahrt|salida|partenza|fino|выезд\p{L}*|отъезд\p{L}*|уезжа\p{L}*)(?!\p{L})|(?<!ทาง)ออก|กลับ|체크아웃|퇴실|나가|떠나|출국|귀국|帰国|回国|退房|离店|離店|离开|チェックアウト|出発|चेक[\s-]*आउट|तक|ก่อน|หลังจาก|หลังวันที่|จนถึง|ถึงวันที่|까지|전에|이후|之前|之后|以前|以後|まで/iu;
/** All that may stand between "3 nights" and its arrival day: after "3 nights, last day …" the day is another one. */
const ARRIVING = /^(?:[\s,.:;()–—、，。-]|(?<!\p{L})(?:from|on|for|the|starting|beginning|arriving|arrival|arrive|check(?:ing)?[\s-]*in|à\s+partir\s+d[ue]|dès|du|le|arrivée|ab|vom|am|dem|anreise|desde|del|el|llegada|a\s+partir\s+del?|dal|dall['’]|il|arrivo|с|со|заезд|starting)(?!\p{L})|ตั้งแต่|เริ่ม|วันที่|เข้าพัก|เช็[กค]อิน|체크인|입실|入住|从|從|チェックイン)*$/iu;
/** "2 to 3 nights", "2 nights, maybe 3": the guest has not said which. */
const COUNT = '(?:\\d|\\b(?:one|two|three|four|five|six)\\b)', OR = '(?:or|to|maybe|ou|oder|o|или|หรือ|ถึง|到|か|또는|[-–~〜])';
const EITHER = new RegExp(`${COUNT}\\s*,?\\s*${OR}\\s*$`, 'iu'), OR_MORE = new RegExp(`^\\s*,?\\s*${OR}\\s*(?:maybe\\s+)?${COUNT}`, 'iu');
/** A length in days: "5-8 December, 3 days" counts either way. */
const DAYS = /(?<!\d)(\d{1,2})\s*(?:days?\b|jours?\b|tage?\b|días?\b|giorni\b|дн\p{L}*|วัน(?!ที่)|일\s*(?:간|동안)|日間|天)/iu;

type Day = { year?: number; month: number; day: number };

function monthIndex(word: string) {
	return MONTH_TESTS.findIndex(test => test.test(word.trim())) + 1;
}

/** A Buddhist-era year is 543 ahead. */
function gregorianYear(value: string | undefined) {
	if (!value) return undefined;
	const year = Number(value);
	return year >= 2400 && year <= 2700 ? year - 543 : year;
}

const iso = (year: number, { month, day }: Day) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

/** A year-less date is the next one still to come. */
function resolve(from: Day, to: Day, today: string): GuestStayDates | null {
	const thisYear = Number(today.slice(0, 4));
	const crossesYear = to.month < from.month;
	let year = from.year ?? (to.year !== undefined ? to.year - (crossesYear ? 1 : 0) : undefined);
	if (year === undefined) year = iso(thisYear, from) >= today ? thisYear : thisYear + 1;
	return valid(iso(year, from), iso(to.year ?? (crossesYear ? year + 1 : year), to), today);
}

function valid(checkIn: string, checkOut: string, today: string): GuestStayDates | null {
	if (!isIsoDate(checkIn) || !isIsoDate(checkOut) || checkIn < today || checkOut <= checkIn || nightsBetween(checkIn, checkOut) > MAX_LOOKUP_NIGHTS) return null;
	return { checkIn, checkOut };
}

type Reader<T> = { pattern: RegExp; read: (match: RegExpExecArray) => T };
const re = (source: string) => new RegExp(source, 'iu');
const day = (month: number, value: string, year?: string): Day => ({ month, day: Number(value), year: gregorianYear(year) });

const RANGES: Reader<[Day, Day] | null>[] = [
	{ pattern: /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)[^\d]{1,20}?(\d{4})-(\d{2})-(\d{2})(?!\d)/u, read: m => [day(Number(m[2]), m[3], m[1]), day(Number(m[5]), m[6], m[4])] },
	// 10 January – 12 January · 30 Dec to 2 Jan 2027
	{ pattern: re(`${DAY}${OF}(${MONTH})${YEAR}${TO}${DAY}${OF}(${MONTH})${YEAR}`), read: m => [day(monthIndex(m[2]), m[1], m[3]), day(monthIndex(m[5]), m[4], m[6])] },
	// January 10 – January 12
	{ pattern: re(`(?<!\\p{L})(${MONTH})\\s*(?:the\\s+)?${DAY}${YEAR}${TO}(${MONTH})\\s*(?:the\\s+)?${DAY}${YEAR}`), read: m => [day(monthIndex(m[1]), m[2], m[3]), day(monthIndex(m[4]), m[5], m[6])] },
	// 10–12 January
	{ pattern: re(`${DAY}${TO}${DAY}${OF}(${MONTH})${YEAR}`), read: m => [day(monthIndex(m[3]), m[1], undefined), day(monthIndex(m[3]), m[2], m[4])] },
	// January 10–12
	{ pattern: re(`(?<!\\p{L})(${MONTH})\\s*(?:the\\s+)?${DAY}${TO}${DAY}${YEAR}`), read: m => [day(monthIndex(m[1]), m[2]), day(monthIndex(m[1]), m[3], m[4])] },
	// 1월 30일부터 2월 2일까지 · 1月10日到12日
	{ pattern: re(`${CJK_MONTH}${CJK_DAY}${TO}(?:(\\d{1,2})\\s*(?:월|月)\\s*)?${CJK_DAY}`), read: m => [day(Number(m[1]), m[2]), day(Number(m[3] ?? m[1]), m[4])] },
	// 20–22/12: only when the last day cannot be a month, so day and month are certain
	{ pattern: /(?<![\d/])(\d{1,2})\s*[-–—]\s*(\d{1,2})\/(\d{1,2})(?![\d/])/u, read: m => Number(m[2]) > 12 ? [day(Number(m[3]), m[1]), day(Number(m[3]), m[2])] : null },
];

const ARRIVALS: Reader<Day>[] = [
	{ pattern: /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/u, read: m => day(Number(m[2]), m[3], m[1]) },
	{ pattern: re(`${DAY}${OF}(${MONTH})${YEAR}`), read: m => day(monthIndex(m[2]), m[1], m[3]) },
	{ pattern: re(`(?<!\\p{L})(${MONTH})\\s*(?:the\\s+)?${DAY}${YEAR}`), read: m => day(monthIndex(m[1]), m[2], m[3]) },
	{ pattern: re(`${CJK_MONTH}${CJK_DAY}`), read: m => day(Number(m[1]), m[2]) },
];
const RELATIVE: Array<[RegExp, number]> = [[/\btomorrow\b|พรุ่งนี้|내일|明天|明日/iu, 1], [/\b(?:today|tonight)\b|วันนี้|คืนนี้|오늘|今天|今日|今晚/iu, 0]];

/** Any other sign of a date left after reading one means the guest wrote more than one. */
const OTHER_DATE = re(`\\d{4}-\\d{2}-\\d{2}|(?<!\\d)\\d{1,2}(?:st|nd|rd|th)\\b|\\d{1,2}\\/\\d{1,2}|\\d{1,2}\\s*(?:${MONTH})|(?<!\\p{L})(?:${MONTH})\\s*\\d{1,2}|\\d\\s*(?:월|月)|\\b(?:tomorrow|today|tonight)\\b|พรุ่งนี้|วันนี้|내일|오늘|明天|今天|明日|今日|\\b(?:week(?:end)?|month)\\b`);

/** "Free between 10 and 15 January for 2 nights?" is about two nights somewhere in the range, not the whole of it. */
function lengthFits(rest: string, nights: number) {
	const stated = NIGHTS.exec(rest), days = stated ? null : DAYS.exec(rest);
	if (stated) return Number(stated[1]) === nights;
	const words = NIGHTS_IN_WORDS.exec(rest);
	if (words) return NIGHT_WORDS[words[1].toLowerCase()] === nights;
	if (A_NIGHT.test(rest)) return false;
	return !days || Number(days[1]) === nights || Number(days[1]) === nights + 1;
}

export function guestStayDates(message: string, today = resortTodayIso()): GuestStayDates | null {
	const said = message.normalize('NFC').replace(/[๐-๙]/gu, digit => String(digit.charCodeAt(0) - 0x0e50)).replace(FILLER, ' ');
	const text = said.replace(LEAVING, ' to ').replace(/\s+/gu, ' ');
	// Every reading below needs a number, and most messages have none.
	if (!/\d/u.test(text)) return null;
	for (const { pattern, read } of RANGES) {
		const match = pattern.exec(text);
		if (!match) continue;
		const days = read(match);
		const rest = text.replace(match[0], ' ');
		if (!days || days.some(({ month }) => !month) || OTHER_DATE.test(rest)) return null;
		const stay = resolve(days[0], days[1], today);
		return stay && lengthFits(rest, nightsBetween(stay.checkIn, stay.checkOut)) ? stay : null;
	}
	const nights = NIGHTS.exec(text);
	if (!nights || NIGHTS.test(text.replace(nights[0], ' '))) return null;
	if (EITHER.test(text.slice(0, nights.index)) || OR_MORE.test(text.slice(nights.index + nights[0].length))) return null;
	const rest = text.replace(nights[0], ' ');
	// "3 nights, leaving 10 January" names the last day, not the first.
	if (said.search(LEAVING) >= 0 || NOT_ARRIVAL.test(rest)) return null;
	const count = Number(nights[1]);
	const leadsToArrival = (at: number) => at < nights.index || ARRIVING.test(rest.slice(nights.index, at));
	const until = (checkIn: string) => isIsoDate(checkIn) && count > 0 ? valid(checkIn, addDaysIso(checkIn, count), today) : null;
	for (const { pattern, read } of ARRIVALS) {
		const match = pattern.exec(rest);
		if (!match) continue;
		const from = read(match);
		if (!from.month || !leadsToArrival(match.index) || OTHER_DATE.test(rest.replace(match[0], ' '))) return null;
		const year = Number(today.slice(0, 4));
		return until(iso(from.year ?? (iso(year, from) >= today ? year : year + 1), from));
	}
	for (const [pattern, offset] of RELATIVE) {
		const match = pattern.exec(rest);
		if (match) return !leadsToArrival(match.index) || OTHER_DATE.test(rest.replace(match[0], ' ')) ? null : until(addDaysIso(today, offset));
	}
	return null;
}
