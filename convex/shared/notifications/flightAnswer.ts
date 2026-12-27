import { MESSAGE_LANGUAGES } from '../guestProfileOptions';
import { DAY_MS } from '../time';

/**
 * Whether a guest's line looks like the answer to "What is your flight number, and when do you land?": a flight
 * number, a date or a time. A question with a time in it ("Can we have dinner at 19:00?") is a question.
 */

/** No letter or digit before, or after: the whole word. Thai, Chinese, Japanese and Korean stand right beside it. */
const FROM = String.raw`(?<![\p{Script=Latin}\p{Script=Cyrillic}\p{N}])`, TO = String.raw`(?![\p{Script=Latin}\p{Script=Cyrillic}\p{N}])`;
const word = (...ways: string[]) => `${FROM}(?:${ways.join('|')})${TO}`;
const some = (...ways: string[]) => new RegExp(ways.join('|'), 'iu');

/** "XX 123", "3K511". Two capitals, or a letter and a digit, before up to four digits. */
const AIRLINE = new RegExp(String.raw`${FROM}(?:[A-Z]{2}|[A-Z]\d|\d[A-Z])[ -]?\d{1,4}[A-Z]?${TO}`, 'u');
/** "xx123" or "xx 123", as people type it: only with three digits, and not after a small word ("at 200"). */
const TYPED = new RegExp(String.raw`${FROM}([a-z]{2}|[a-z]\d|\d[a-z])[ -]?\d{3,4}${TO}(?! ?(?:baht|thb|eur|euros?|usd|km|m|g|kg|€|\$|฿))`, 'iu');
const SMALL_WORDS = new Set('ab al am an as at au be by ca da de di do du el em en es et he hi if il in is it je la le lo me mi my ne no nr of ok on or os ou se si so su te to tu um un up us we ya yo zu'.split(' '));
/** "flight 123", "Flugnummer: 123". */
const NAMED = some(String.raw`(?:flight|flug(?:nummer)?|vol|vuelo|volo|рейс|เที่ยวบิน|ไฟลท์|ไฟล์ท|航班|フライト|便名|항공편|편명|उड़ान|फ्लाइट)(?: ?(?:number|nummer|num[eé]ro|número|no|nr|n°|номер|หมายเลข|号|號|番号|번호|नंबर|is|ist|est|es|è))*[ .:#-]*\d{1,4}${TO}`);

const NOT_MONEY = String.raw`(?! ?(?:€|\$|£|฿|%|元|円|원|บาท|baht|thb|eur|usd|km|kg|m²))`;
const TIME = some(
	// 14:20, 14.20, 14h20, 14 Uhr 20
	String.raw`(?<![\d.,:/€$£฿-])(?:[01]?\d|2[0-3])(?:[:.]| ?h ?| ?uhr )[0-5]\d(?![\d:]|[.,/]\d)${NOT_MONEY}`,
	word(String.raw`\d{1,2} ?(?:a\.?m|p\.?m|o['’]?clock|uhr|baje)`, String.raw`(?:[6-9]|1\d|2[0-3]) ?h`, String.raw`(?:a las?|alle|um|gegen) \d{1,2}`, String.raw`at \d{1,2}(?= ?(?:$|[.,!]|on |in the ))`, String.raw`(?:в|к|около|после) \d{1,2} ?час(?:а|ов)?`,
		'noon', 'midnight', 'mittags', 'mitternacht', 'à midi', 'minuit', 'mediod[ií]a', 'medianoche', 'mezzogiorno', 'mezzanotte', 'в полдень', 'в полночь'),
	String.raw`\d{1,2} ?(?:โมง|น\.|นาฬิกา|ทุ่ม|[点點時时](?![間间])|시(?!간)|बजे)`, String.raw`(?:บ่าย|ตี) ?(?:\d|หนึ่ง|สอง|สาม|สี่|ห้า)`, '(?:หนึ่ง|สอง|สาม|สี่|ห้า)ทุ่ม',
	'(?:上午|下午|晚上|早上|凌晨|中午)[一二两兩三四五六七八九十]{1,3}[点點時时]', '(?:오전|오후|저녁|밤|새벽|아침) ?(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두) ?시(?!간)',
);

/** "13 November", "Nov 13", "13. Nov.", "Friday": as each language writes them. Made when the first one is needed. */
let named: RegExp | undefined;
function dateNames() {
	if (named) return named;
	const months = new Set<string>(), days = new Set<string>(), bare = new Set<string>();
	for (const locale of [...MESSAGE_LANGUAGES, 'en-GB']) {
		const names = (type: 'month' | 'weekday', count: number, options: Intl.DateTimeFormatOptions) => {
			const format = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
			return Array.from({ length: count }, (_, i) => format.formatToParts(type === 'month' ? Date.UTC(2026, i, 1) : Date.UTC(2026, 0, 1 + i)).find((part) => part.type === type)?.value.normalize('NFKC').replace(/\.$/, '') ?? '');
		};
		// Months that are a number (11月) are read below.
		for (const month of ['long', 'short'] as const) for (const name of names('month', 12, { day: 'numeric', month })) if (/^\D{3,}$/u.test(name)) months.add(name);
		for (const name of names('weekday', 7, { weekday: 'long' })) (/[\p{Script=Latin}\p{Script=Cyrillic}]/u.test(name) ? days : bare).add(name);
	}
	const month = `(?:${[...months].map((name) => name.replace(/\./g, '\\.')).join('|')})`;
	return named = some(word(String.raw`\d{1,2}(?:st|nd|rd|th|\.|er)?(?: ?(?:of|de))? ?${month}`, String.raw`${month}\.? \d{1,2}(?:st|nd|rd|th)?`, ...days), ...bare);
}
const DATE = some(
	String.raw`(?<!\d)\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?!\d)`, String.raw`(?<![\d.])\d{1,2}\. ?\d{1,2}\.(?: ?\d{2,4})?(?!\d)`, String.raw`(?<![\d-])\d{1,2}-\d{1,2}-\d{2,4}(?![\d-])`, String.raw`\d{1,2} ?[月월] ?\d{1,2}`,
	// 13/11 and 11/13, not "24/7"
	String.raw`(?<![\d/])(?!24/7(?!\d))(?:(?:[12]\d|3[01]|0?[1-9])/(?:1[0-2]|0?[1-9])|(?:1[0-2]|0?[1-9])/(?:[12]\d|3[01]))(?:/\d{2,4})?(?![\d/])`,
	word(String.raw`(?:on|the) \d{1,2}(?:st|nd|rd|th)(?= ?(?:$|[.,!]|at |of ))`),
);

/** A sentence that starts like a question, after a greeting: many people leave the question mark out. */
const ASKS = new RegExp(`^${String.raw`[¿¡ ]*(?:(?:hi|hello|hey|hallo|bonjour|hola|ciao|ok|okay|and|und|et|also|please|bitte|sorry|thanks|thank you|danke|merci|gracias|grazie|привет|здравствуйте|а|и)[ ,!.]+){0,3}`}(?:${[
	'can', 'could', 'may', 'shall', 'should', 'would', 'is', 'are', 'do', 'does', 'did', 'what', 'whats', "what['’]s", 'when', 'where', 'which', 'who', 'how', 'why', 'any', '(?:will|have|has) (?:you|there|the|it|i|we|my|our)',
	'kann', 'können', 'könnten?', 'könnt', 'gibt', 'wann', 'wo', 'wie', 'was', String.raw`welche\p{L}*`, 'darf', 'dürfen', 'geht', String.raw`(?:ist|sind|hat|haben|wird|werden) (?:sie|ihr|es|das|der|die|den|dort|ein\p{L}*)`,
	'peut', 'peux', 'pouvez', String.raw`pourr\p{L}+`, 'puis', 'est-ce', 'quand', 'où', 'comment', 'combien', String.raw`quel\p{L}*`, 'à quelle', 'avez', 'y a',
	String.raw`puede\p{L}*`, 'puedo', 'podemos', String.raw`podr[ií]a\p{L}*`, 'cu[aá]ndo', 'd[oó]nde', 'c[oó]mo', 'qu[eé]', String.raw`cu[aá]l\p{L}*`, String.raw`cu[aá]nt\p{L}*`, 'hay', 'tienen?', 'es posible', 'a qu[eé]',
	'possiamo', 'posso', 'potete', 'può', String.raw`potre\p{L}+`, 'quando', 'dove', 'come', 'quale', 'quali', String.raw`quant\p{L}`, 'che', 'a che', "c['’]è", 'ci sono', 'avete', 'è possibile',
	'можно', 'можем', 'могу', 'когда', 'где', 'как', 'сколько', String.raw`как(?:ой|ая|ие|ое)`, 'есть ли', 'во сколько', 'почему', 'क्या', 'कब', 'कहाँ', 'कहां', 'कैसे', String.raw`कितन\p{M}*`, 'कौन', 'kya', 'kab', 'kahan',
].join('|')})${TO}`, 'iu');
/** Words that make a question wherever they stand. */
const ASKED = some('ไหม|มั้ย|มั๊ย|หรือเปล่า|หรือไม่|อะไร|เมื่อไหร่|เมื่อไร|ที่ไหน|กี่โมง|เท่าไหร่|ยังไง|อย่างไร', '吗|嗎|呢|什么|什麼|几点|幾點|哪|怎么|怎麼|多少|能不能|可以|是否', '[すたい]か[。 ]*$|何|いつ|どこ|いくら|どう', '까요|나요|가요|몇 ?시|언제|어디|얼마|어떻', `${FROM}ли${TO}`);
/** Words of a flight or an arrival: with a date or a time, no doubt what it is about. */
const ARRIVES = some(String.raw`${FROM}(?:land(?:s|ed|ing)?${TO}|eta${TO}|touch(?:ing)? ?down|arriv|flight|flug|ankunft|ankomm|kommen .*an${TO}|landen|lande${TO}|anreise|atterr|vols?${TO}|vuelo|lleg|aterri|volo${TO}|voli${TO}|рейс|прил[её]т|призем|прибы|прибуд)`, 'ลงเครื่อง|เครื่องลง|ไฟล|เที่ยวบิน|ถึง', '到达|抵达|到達|抵達|降落|落地|航班|到着|着きます|着く|着陸|フライト', '도착|착륙|비행|항공', 'पहुँच|पहुंच|लैंड|फ्लाइट|उड़ान');

/** "ETA 1420": only beside such a word, and not a year. */
const BARE_TIME = some(String.raw`(?<!\d)(?!202\d)(?:[01]\d|2[0-3])[0-5]\d(?!\d)${NOT_MONEY}`);

/** One sentence at a time: "We land at 14:20! Is there a gym?" is an answer and a question. The full stop of "13. November" ends nothing. */
const SENTENCES = /(?<=[!?]|(?<!\d)\.) +|(?<=[。！？])|\n+/u;
const LONGEST = 1000;

/** `sure`: a flight number, or when they arrive. `maybe`: a date or a time that could be about something else. */
export function flightAnswer(text: string | undefined): 'sure' | 'maybe' | null {
	if (!text) return null;
	const said = text.slice(0, LONGEST).normalize('NFKC').replace(/[^\S\n]+/g, ' ').trim(), typed = TYPED.exec(said);
	if (AIRLINE.test(said) || NAMED.test(said) || (typed && !SMALL_WORDS.has(typed[1].toLowerCase()))) return 'sure';
	let answer: 'maybe' | null = null;
	for (const sentence of said.split(SENTENCES)) {
		const arrives = ARRIVES.test(sentence);
		if (!TIME.test(sentence) && !DATE.test(sentence) && !(arrives && BARE_TIME.test(sentence)) && !dateNames().test(sentence)) continue;
		const opens = ASKS.test(sentence);
		if (arrives && !opens && !ASKED.test(sentence)) return 'sure';
		if (!opens && !/\?/.test(sentence) && !ASKED.test(sentence)) answer = 'maybe';
	}
	return answer;
}

/** For this long a message of ours tells what a guest may be writing about: longer when it asked them something. */
export const freshFor = (asked: unknown) => (asked ? 3 : 2) * DAY_MS;
