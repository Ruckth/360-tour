/**
 * What a guest's own words ask for: a yes, a cancellation, "is this resort real?". Pure text rules
 * for the languages the concierge answers in. Each one opens a gate (a booking, a cancellation) or
 * replaces the reply, so an unclear message must fail closed: the concierge then asks again.
 */

const MAX_YES_LENGTH = 80;
const END = String.raw`(?![\p{Script=Latin}\p{Script=Cyrillic}\p{N}])`;
const latin = (alternatives: string) => String.raw`(?:${alternatives})${END}`;

/** A clear yes. Longest phrases first: the scan is greedy. */
const STRONG_YES = [
	latin([
		String.raw`(?:please\s+)?confirm(?:ed)?(?:\s+(?:it|this|that|(?:the|my)\s+booking|booking))?`, String.raw`i\s+(?:confirm|agree)`, 'agreed',
		String.raw`(?:please\s+)?go\s+ahead(?:\s+(?:and\s+book(?:\s+it)?|with\s+(?:it|this|the\s+booking)))?`, String.raw`(?:please\s+)?(?:book|do)\s+it`, String.raw`please\s+(?:do|book|proceed)`, 'proceed',
		String.raw`that['’]?s\s+(?:right|correct)`, 'correct', 'yes', 'yeah', 'yep', 'yup',
		String.raw`oui`, String.raw`je\s+confirme`, String.raw`d['’]accord`, 'ja', String.raw`ich\s+bestätige`, 'einverstanden', 's[ií]', 'confirmo', String.raw`de\s+acuerdo`, 'adelante', 'sì', 'confermo', String.raw`va\s+bene`, String.raw`d['’]accordo`,
		'да', 'подтверждаю', 'согласен', 'согласна',
	].join('|')),
	'ยืนยัน(?:การ)?(?:จอง)?', 'คอนเฟิ(?:ร์)?ม', 'ใช่', 'ตกลง', 'ถูกต้อง', 'จอง(?:ให้|ได้)?เลย', 'ได้เลย', 'เอาเลย',
	String.raw`확인(?:했습니다|합니다|해\s*주세요)?`, String.raw`(?:예약|진행|확정)(?:해\s*주세요|할게요|하겠습니다|합니다)`, '동의(?:합니다|해요)', '맞(?:아요|습니다)', '네', '예', '넵',
	'はい', String.raw`(?:確認|予約)(?:しました|してください|します)`, '是的', '是', '确认(?:预订)?', '確認(?:預訂)?', String.raw`जी\s+हा[ँं]`, 'हा[ँं]', String.raw`पुष्टि(?:\s+(?:करें|करता\s+हूँ|करती\s+हूँ))?`,
].join('|');
const WEAK_YES = [latin('ok(?:ay|ey)?|sure'), 'โอเคร?', String.raw`ได้(?=\s*(?:ครับ|คับ|ค่ะ|คะ))`, '좋(?:아요|습니다)', '好的?', '可以', '没问题', String.raw`ठीक\s+है`].join('|');
const POLITE = [
	latin(String.raw`please|pls|s['’]il\s+vous\s+pla[iî]t|por\s+favor|bitte|per\s+favore|пожалуйста`),
	'นะ', 'ครับผม', 'ครับ', 'คับ', 'ค่ะ', 'คะ', 'จ้า', 'จ้ะ', 'เลย', String.raw`부탁(?:드립니다|드려요|해요)`, 'お願いします', '请', String.raw`कृपया`,
].join('|');
const THANKS = [latin(String.raw`thanks|thank\s+you(?:\s+(?:so|very)\s+much)?|merci|gracias|danke|grazie|спасибо`), 'ขอบคุณ(?:มาก)?', '감사(?:합니다|해요)', 'ありがとう(?:ございます)?', '谢谢', '謝謝', 'धन्यवाद'].join('|');
const CANCEL_IT = [latin(String.raw`cancel(?:\s+(?:it|this|that|(?:the|my)\s+booking))?`), 'ยกเลิก(?:ได้)?เลย', String.raw`취소해\s*주세요`].join('|');
/** Emoji that go with a yes. Any other one ("ok ❌", "sure 🤔") makes the message unclear. */
const HAPPY_EMOJI = '👍👌👏🙌🙏🤝💪🤙🙋🙆🙇♀♂😊🙂😀😃😄😁😆😍🥰😘🤗😉😎🤩🥳😇☺😋✅✔☑💯❤🧡💛💚💙💜🤍🤎🖤💕💖💗💓💞♥🎉🎊✨⭐🌟🌸🌺🌹🌻🌴🏖🏝☀🌞🌊';
/** Spaces, light punctuation and happy emoji may separate the parts; a question mark never does. */
const SEPARATORS = String.raw`\s,.!~、。！，ㅎㅋ\u200d\ufe0f\p{Emoji_Modifier}${HAPPY_EMOJI}`, SEPARATOR = `[${SEPARATORS}]+`;

const scanner = (source: string) => new RegExp(source, 'iuy');
const SCAN = { strong: scanner(STRONG_YES), weak: scanner(WEAK_YES), polite: scanner(POLITE), thanks: scanner(THANKS), cancel: scanner(CANCEL_IT), separator: scanner(SEPARATOR) };

/** The parts of a message made only of yes, please and thanks words; null when anything else is in it. */
function yesParts(message: string) {
	const text = message.normalize('NFKC').trim();
	if (!text || text.length > MAX_YES_LENGTH) return null;
	const found = { strong: false, weak: false, thanks: false, cancel: false };
	for (let at = 0; at < text.length;) {
		let next = at;
		for (const kind of ['separator', 'strong', 'cancel', 'weak', 'polite', 'thanks'] as const) {
			SCAN[kind].lastIndex = at;
			const match = SCAN[kind].exec(text);
			if (!match?.[0]) continue;
			if (kind !== 'separator' && kind !== 'polite') found[kind] = true;
			next = at + match[0].length;
			break;
		}
		if (next === at) return null;
		at = next;
	}
	return found;
}

/** Nothing but a yes: "yes, but…", "yes, for 3 guests" and "ok thanks" (often a goodbye) are not one. */
export function isGuestConfirmation(message: string) {
	const parts = yesParts(message);
	return Boolean(parts && (parts.strong || (parts.weak && !parts.thanks)));
}

/** A yes that may create the booking just summarised, so never one that says cancel. */
export function confirmsBooking(message: string) {
	return isGuestConfirmation(message) && !yesParts(message)?.cancel;
}

/** A yes to "Cancel this booking?", so never one that asks to book. */
export function confirmsCancellation(message: string) {
	return isGuestConfirmation(message) && Boolean(yesParts(message)?.cancel || !/book|จอง|예약|予約|预订|預訂/iu.test(message));
}

/** Not being able to come is a reason to cancel, not a "don't". */
const CANNOT_COME = /\b(?:can(?:['’]?t|not| not)|won['’]?t|(?:are|is|am|['’]re|['’]m)?\s*(?:not|no longer|unable to)|aren['’]?t|isn['’]?t|no longer)\s+(?:be\s+able\s+to\s+)?(?:make\s+it|come|coming|travel(?:l?ing)?|go|going|attend(?:ing)?|be\s+there)\b(?!\s+to\b)(?:\s+any\s*more)?/giu;
const NEGATION = String.raw`\b(?:no|not|don['’]?t|do\s+not|doesn['’]?t|didn['’]?t|never|without|nobody|won['’]?t|cannot|can['’]?t|shouldn['’]?t|isn['’]?t|wasn['’]?t|non)\b`;

/** "Don't go ahead and cancel": the "and" does not start a new request. */
const DONT_PROCEED = /\b(?:don['’]?t|do\s+not|never)\s+(?:(?:please|just|actually)\s+)?(?:go(?:\s+ahead)?|proceed|continue|try)\s+(?:and|with|to)\b[^.!?;\n]{0,30}cancel|\b(?:don['’]?t|do\s+not|never)\s+want\b[^.!?;,\n]{0,20}\bto\s+(?:just\s+)?cancel|\bcancel\s+nothing\b|\b(?:forget|stop|drop|undo)\s+(?:about\s+)?(?:the\s+|my\s+)?cancel/iu;
/** The guest's own answer after the word: "Cancel it? No.", "ยกเลิกไหม ไม่ครับ". A no before it ("No, cancel it") is the opposite. */
const NO_AFTER = /(?:cancel|ยกเลิก|취소)[^\n]*[\s.!?,;:…-](?:(?:no+|nope|nah|never|don['’]?t|do\s+not|not\s+(?:now|yet|really))(?:\s+(?:thanks?|thank\s+you|way|please))?|(?:no,?\s+)?(?:keep|leave)\s+it|ไม่(?:ใช่|ต้อง)?(?:นะ)?(?:ครับ|คับ|ค่ะ|คะ)?|아니(?:요|오)?|아뇨)[\s.!]*$/iu;

/** "Don't cancel" in any order; only this stops a cancellation request, not a "not" elsewhere in the message. */
function refusesCancellation(message: string) {
	if (DONT_PROCEED.test(message) || NO_AFTER.test(message)) return true;
	const clauses = message.replace(CANNOT_COME, ' . ').split(/[.!?,;\n]+|\b(?:please|so|but|then|just|and|because|since|as)\b/iu);
	if (clauses.some(clause => new RegExp(String.raw`${NEGATION}[^\n]*cancel`, 'iu').test(clause) || /^\s*(?:no\s+)?(?:don['’]?t|do\s+not)(?:\s+(?:do\s+(?:it|that)|please))?\s*$/iu.test(clause))) return true;
	return /(?:ไม่|อย่า|ห้าม)(?:เพิ่ง|ต้องการ|ต้อง|อยาก|ได้|ขอ|ให้|คิด|จะ|ทำการ|ทำ|กด|รีบ|สั่ง|ที่|บอก|ยืนยัน|การ|พึ่ง)*ยกเลิก|취소(?:하고|를|는)?\s*(?:싶지|원하지|원치)\s*않|취소(?:는|를|은)?\s*(?:(?:진행|처리|신청)(?:은|을)?\s*)?(?:하지|안(?=\s|하|할|해)|말고|못)|안\s*취소|취소[^.!?,\n]{0,10}아(?:니에|닙)/iu.test(message);
}

export function isCancellationRequest(message: string) {
	return /cancel|ยกเลิก|취소/iu.test(message) && !refusesCancellation(message);
}

/** Not being able to come, in Thai and Korean; "못 가면" (if we can't come) is not one. */
const CANNOT_COME_ASIAN = /(?:ไป|มา|เดินทาง|เข้าพัก)ไม่ได้(?:แล้ว)?|ไม่(?:ได้)?(?:ไป|มา)(?:แล้ว)?|ไม่เอาแล้ว|ไม่เอา(?!\s*(?:แล้ว|การ|ที่จะ|จะ)*\s*ยกเลิก)|못\s*(?:가|갈|와|올)(?![^\s.!?,]*면)[^\s.!?,]*(?:\s*(?:것|거)\s*같[^\s.!?,]*|\s*(?:됐|되|돼)(?![^\s.!?,]*면)[^\s.!?,]*)?/gu;
/** Every word a plain "cancel it" is made of. Longest first where one starts another. */
const CANCELLING = new RegExp([
	latin([
		'cancel(?:l?ation|ar|are)?', String.raw`(?:my|our|this|the)\s+stay`, String.raw`confirm(?:ed)?(?!\s+(?:(?:the|my|our|this)\s+)?(?:booking|reservation))`, String.raw`(?:want|need|have|like)\s+to`, String.raw`(?:could|can)\s+you\s+please`, String.raw`go\s+ahead`, String.raw`(?:my|our)\s+plans?\s+(?:have\s+|has\s+)?changed`, String.raw`thank\s+you(?:\s+(?:so|very)\s+much)?`,
		'yes|yeah|yep|yup|okay|ok|sure|correct|please|pls|just|now|right|immediately|asap|then|it|this|that|the|my|our|whole|entire|booking|reservation|trip|villa|room',
		String.raw`(?:i|we)['’]d`, String.raw`(?:i|we)(?:['’]m|['’]re|\s+am|\s+are)\s+(?:sick|ill|sorry)`, 'i|we|would|for|me|us|and|so|because|since|as|sorry|unfortunately|thanks|hi|hello',
		String.raw`por\s+favor`, String.raw`per\s+favore`, 's[ií]|sì|quiero|mi|la|reserva|gracias|voglio|vorrei|mia|prenotazione|grazie',
	].map(words => String.raw`(?<!\p{L})(?:${words})`).join('|')),
	'ยกเลิก(?:การจอง|จอง)?|ขอบคุณ(?:มาก)?|ขอโทษ|ขออนุญาต|ขอ|ต้องการ|อยาก|จะ|ใช่|ตกลง|โอเค|ยืนยัน(?!\\s*การจอง)|การ|ให้|หน่อย|ได้เลย|เลย|ด้วย|ที|นะ|ครับผม|ครับ|คับ|ค้าบ|ค่ะ|คะ|ค่า|จ้า|จ้ะ|รบกวน|ช่วย|ทำ|ไป|ก่อน(?!\\s*ยกเลิก)|ผม|ดิฉัน|ฉัน|หนู|เรา|วิลล่า|ที่พัก|ห้อง(?:พัก)?|นี้|เพราะ|พอดี|ติดธุระ|สวัสดี',
	String.raw`취소(?:를)?(?:\s*(?:진행|처리))?|하고\s*싶(?:어요|습니다)|하려고\s*(?:해요|합니다)|하겠습니다|할게요|합니다|해\s*(?:주세요|줘요?|주십시오)|해요|해|부탁(?:드립니다|드려요|해요)|요청(?:합니다|드립니다)|예약|숙박|확인|맞(?:아요|습니다)|저희|저는|제|그냥|지금|바로|좀|이|그|을|를|은|는|네|넵|예|요|감사(?:합니다|해요)|죄송(?:합니다|해요|하지만)`,
].join('|'), 'giu');
/** What may stand between those words; a question mark, a "🤔" or any word not listed above may not. */
const NOTHING_ELSE = new RegExp(String.raw`^[${SEPARATORS};:'"’()ㅠㅜ🙁☹😢😭😔😞😥❌-]*$`, 'iu');

/**
 * May "Cancel this booking?" be carried out on this answer? A plain yes, or a message in which every word is about
 * cancelling. This one ends a booking, so a word that is not understood ("only the massage", "move it instead",
 * "later", "how much") is asked again; a plain yes to that always works.
 */
export function carriesOutCancellation(message: string) {
	if (confirmsCancellation(message)) return true;
	const text = message.normalize('NFC');
	// "Cancel the cancellation" says it twice and means the opposite.
	return text.length <= 200 && text.match(/cancel|ยกเลิก|취소/giu)?.length === 1 && isCancellationRequest(text) && NOTHING_ELSE.test(text.replace(CANNOT_COME, ' ').replace(CANNOT_COME_ASIAN, ' ').replace(CANCELLING, ' '));
}

type RealityRule = {
	/** Always about whether to trust this site. */
	alone: RegExp;
	/** Reality words that also describe a massage, a price or a pool: they count only next to the resort. */
	word: string;
	place: string;
	/** `place` must lead straight into `word`: languages where other words between them change the subject. */
	adjacent?: true;
	/** The whole message is the question ("Is this real?"). */
	bare?: RegExp;
	/** Phrases where the reality word describes something the resort sells. */
	product?: RegExp;
};

const EN_PRODUCT = String.raw`(?:massages?|spa|foods?|cuisine|dish(?:es)?|meals?|dinners?|lunch|breakfasts?|cooking|chefs?|restaurants?|curry|curries|coffee|tea|recipes?|flavou?rs?|experiences?|culture|crafts?|leather|wood|teak|silk|plants?|flowers?|grass|beach(?:es)?|sand|pools?(?!\s+villa)|kitchens?|beds?|ovens?|price|prices|pricing|costs?|rates?|totals?|times?|person|people|human|agent|staff|host|photos?|pictures?|images?|reviews?|discounts?|deals?|savings?|payments?|cards?|emails?)`;
const EN_REAL = 'real|genuine|authentic|verified|fake|legit';

export type RealityLocale = 'en' | 'th' | 'zh-CN' | 'ja' | 'ko' | 'hi' | 'ru' | 'fr' | 'es' | 'it' | 'de';

/** English first: words it shares with another language ("real", "hotel") read as English. */
const REALITY: Record<RealityLocale, RealityRule> = {
	en: {
		alone: /\b(?:scam|scammers?|fraud|fake|legit|legitimate)\b/u, word: String.raw`\b(?:real|genuine|exists?|authentic|verified)\b`,
		place: String.raw`\b(?:resorts?|hotel|place|property|business|company|site|website|page|account|villas?|auralis)\b`,
		bare: /^(?:hi\s*|hello\s*)?(?:is|are)\s+(?:this|it|you|that|these)\s+(?:all\s+|actually\s+|really\s+|even\s+)*(?:for\s+real|real|genuine|authentic|verified)$/u,
		product: new RegExp(String.raw`\b(?:${EN_REAL})(?:[\s-]+(?!resort|hotel|place|property|business|company|site|website|villa)[\p{L}-]+){0,2}[\s-]+${EN_PRODUCT}\b|\b${EN_PRODUCT}\b(?:(?!\b(?:resort|hotel|place|property|business|company|site|website)\b)[^.!?]){0,25}\b(?:${EN_REAL}|exists?)\b|\b(?:reviews?|photos?|pictures?)\b[^.!?]{0,40}\b(?:${EN_REAL})\b`, 'gu'),
	},
	th: {
		alone: /หลอกลวง|มิจฉาชีพ|ปลอม|มีอยู่จริง|ที่พักจริง|รีสอร์[ตท]จริง|โรงแรมจริง|เว็บ(?:ไซต์)?จริง/u, word: '(?:จริง(?:ไหม|มั้ย|หรือ|รึ))',
		place: '(?:ที่พัก|รีสอร์[ตท]|โรงแรม|เว็บ(?:ไซต์)?|ที่นี่|เพจ|auralis cove retreat)(?:นี้|แห่งนี้|นี่|เป็น|มี|อยู่|ของ|คือ|\\s)*', adjacent: true,
		bare: /^(?:นี่|อันนี้)?(?:เป็น|มี|ของ)?จริง(?:ไหม|มั้ย|หรือเปล่า)(?:ครับ|คะ|ค่ะ)?$/u,
	},
	'zh-CN': {
		alone: /真实存在|骗局|诈骗|騙|虚假|假的/u, word: '(?:真的(?!有|免费|可以|能|很|便宜|会|包)|真实|存在)',
		place: '(?:度假村|酒店|别墅|网站|民宿|这里|这个地方|auralis cove retreat)(?:是|到底|究竟|\\s)*', adjacent: true, bare: /^(?:这)?是?真的吗?$/u,
	},
	ja: {
		alone: /実在|存在しますか|詐欺|偽物|偽サイト|本当にある(?:リゾート|ホテル|宿|場所|施設|会社|の)|(?:(?:この|その|あの)(?:リゾート|ホテル|宿)|auralis cove retreat)\s*(?:は|が)\s*ありますか/u, word: '(?:本物|本当(?:ですか|なの|に(?:実在|存在)))',
		place: '(?:リゾート|ホテル|宿|サイト|会社|auralis cove retreat)', bare: /^(?:これは)?(?:本当|本物)(?:ですか|なの)?$/u,
		product: /(?:本物|本格的?)の?(?:タイ|マッサージ|料理)/gu,
	},
	ko: {
		alone: /실존|사기\s*(?:인가|아닌|아니|죠|예요|입니까|같|업체|사이트)|가짜|정말\s*있는\s*(?:곳|리조트|숙소|호텔)|(?:(?:이|그|저)\s*(?:리조트|숙소|호텔)|auralis cove retreat)\s*(?:가|이|은|는)\s*(?:정말\s*)?있나요/u,
		word: '(?:진짜|실제|존재)', place: '(?:리조트|숙소|호텔|사이트|홈페이지|업체|여기|이곳|auralis cove retreat)', bare: /^(?:이거\s*)?(?:진짜|실제)(?:예요|인가요|에요|입니까)$/u,
		product: /(?:실제|진짜|정말)로?\s*(?:요금|가격|비용|총액|금액|할인|사진|후기|리뷰|위치|거리|시간|맛|태국|타이|전통|마사지|음식|요리|상담원|사람|직원)/gu,
	},
	hi: {
		alone: /धोखा|घोटाला|नकली|फर्जी/u, word: '(?:असली|वास्तविक|सच में|मौजूद)', place: '(?:resort|रिज़ॉर्ट|रिसॉर्ट|होटल|जगह|साइट|वेबसाइट|auralis)',
		product: /(?:असली|वास्तविक)\s*(?:थाई|मसाज|मालिश|कीमत|दाम|खाना|भोजन)/gu,
	},
	ru: {
		alone: /мошенничеств|мошенник|скам|фейк|подделк|легитим/u, word: '(?:настоящ|реальн|существу)', place: '(?:курорт|отел|вилл|сайт|мест|auralis)',
		product: /(?:настоящ|реальн)\S*\s+(?:тайск|массаж|цен|стоимост|кухн|ед[аы]|фото|отзыв|человек)/gu,
	},
	fr: {
		alone: /\b(?:arnaque|légitime|escroquerie)\b/u, word: String.raw`\b(?:réel(?:le)?|vraie?|existe|faux|fausse|authentique)\b`, place: String.raw`\b(?:resort|h[ôo]tel|site|lieu|endroit|établissement|auralis)\b`,
		product: /\b(?:vraie?s?|réel(?:le)?s?|authentiques?)\s+(?:massages?|cuisine|plats?|prix|tarifs?|photos?|personne)\b|\b(?:massages?|cuisine|plats?|prix|tarifs?|photos?)\s+(?:\S+\s+){0,2}(?:réel(?:le)?s?|vraie?s?|authentiques?)\b/gu,
	},
	es: {
		alone: /\b(?:estafa|fraude|legítim[oa])\b/u, word: String.raw`\b(?:existe|falso|falsa|auténtico|auténtica|verdadero|verdadera|real)\b`, place: String.raw`\b(?:resort|hotel|sitio|lugar|web|página|alojamiento|auralis)\b`,
		bare: /^¿?\s*(?:esto\s+)?es\s+(?:esto\s+)?(?:real|verdadero|auténtico)$/u,
		product: /\b(?:masajes?|cocina|comida|precios?|tarifas?|fotos?)\s+(?:\S+\s+){0,2}(?:reale?s?|auténtic[oa]s?|verdader[oa]s?)\b|\b(?:auténtic[oa]s?|verdader[oa]s?)\s+(?:masajes?|cocina|comida|precios?|fotos?)\b/gu,
	},
	it: {
		alone: /\b(?:truffa|legittim[oa])\b/u, word: String.raw`\b(?:esiste|falso|falsa|autentico|autentica|vero|vera|reale?)\b`, place: String.raw`\b(?:resort|hotel|sito|posto|struttura|auralis)\b`,
		bare: /^(?:è|e)\s+(?:tutto\s+)?(?:vero|reale)$/u,
		product: /\b(?:massaggi?o?|cucina|cibo|prezz[oi]|tariff[ae]|foto)\s+(?:\S+\s+){0,2}(?:reali?|autentic[oaih]+|ver[oaie])\b|\b(?:autentic[oaih]+|ver[oaie])\s+(?:massaggi?o?|cucina|cibo|prezz[oi]|foto)\b/gu,
	},
	de: {
		alone: /\b(?:betrug|legitim|fake)\b/u, word: String.raw`\b(?:echt\w*|existiert|real|wirklich(?=\s+(?:echt|existiert|real)))\b`, place: String.raw`\b(?:resort|hotel|seite|website|ort|unterkunft|firma|auralis)\b`,
		bare: /^ist\s+(?:das|es)\s+(?:echt|real)$/u,
		product: /\becht\w*\s+(?:thai\S*|massage\S*|küche|essen|preis\S*|fotos?|person|mensch\S*)/gu,
	},
};
const GAP = '[^.!?。！？\\n]{0,40}';
const LATIN_LOCALES = new Set<RealityLocale>(['fr', 'es', 'it', 'de']);

/** The language of a question whether this resort or site can be trusted (not whether a massage is authentic or a price is final); null for any other message. */
export function realityQuestionLocale(message: string): RealityLocale | null {
	const text = message.normalize('NFKC').trim().toLocaleLowerCase();
	if (!text) return null;
	const whole = text.replace(/[\s?!.？！。]+$/u, '');
	// "What is the real price at the hotel?" is about a price; "real" and "hotel" are Spanish words too.
	const englishProduct = /\b(?:is|are|the|does|what|how|can|your?)\b/u.test(text) && text.search(REALITY.en.product!) >= 0;
	const asked = (Object.entries(REALITY) as Array<[RealityLocale, RealityRule]>).find(([locale, rule]) => {
		if (englishProduct && LATIN_LOCALES.has(locale)) return false;
		const rest = rule.product ? text.replace(rule.product, ' ') : text;
		return rule.alone.test(rest) || Boolean(rule.bare?.test(whole))
			|| new RegExp(rule.adjacent ? `${rule.place}${rule.word}` : `${rule.place}${GAP}${rule.word}|${rule.word}${GAP}${rule.place}`, 'u').test(rest);
	});
	return asked ? asked[0] : null;
}

export const isRealityQuestion = (message: string) => realityQuestionLocale(message) !== null;

/** What a guest asks about, most telling first: "Can I cancel my massage?" is about cancelling. */
const SUBJECTS = [
	{
		en: 'cancelling or a refund', th: 'การยกเลิกหรือคืนเงิน',
		words: /\b(?:cancel|refund|storn|erstatt|reembols|annul|rembours|rimbors)|(?<!\p{L})(?:отмен|возврат)|ยกเลิก|คืนเงิน|เงินคืน|キャンセル|返金|취소|환불|取消|退款|रद्द|रिफ़?ंड/iu,
	},
	{
		en: 'a payment', th: 'การชำระเงิน',
		words: /\b(?:pay|deposit|invoice|receipt|zahl|bezahl|anzahlung|rechnung|pago|pagar|paiement|payer|acompte|pagare|pagamento|caparra)|(?<!\p{L})(?:оплат|плати|депозит)|ชำระ|จ่าย|โอน|มัดจำ|ใบเสร็จ|支払|領収|결제|영수증|付款|支付|定金|发票|भुगतान|रसीद/iu,
	},
	{
		en: 'a massage', th: 'นวด',
		words: /\b(?:massag|masaj|spa\b)|(?<!\p{L})(?:массаж|спа(?!\p{L}))|นวด|สปา|マッサージ|スパ|마사지|按摩|水疗|मसाज|मालिश/iu,
	},
	{
		en: 'check-in or check-out', th: 'เช็คอินหรือเช็คเอาท์',
		words: /\bcheck[\s-]?(?:in|out)\b|(?<!\p{L})(?:заезд|выезд|заселени)|เช็คอิน|เช็คเอา|チェックイン|チェックアウト|체크\s?인|체크\s?아웃|入住|退房|चेक[\s-]?(?:इन|आउट)/iu,
	},
	{
		en: 'getting here', th: 'การเดินทางมาที่นี่',
		words: /\b(?:airport|how (?:do|can) i get|directions|pick[\s-]?up|taxi|shuttle|flughafen|anfahrt|aeropuerto|cómo llegar|aéroport|comment venir|aeroporto|come arrivare)|(?<!\p{L})(?:аэропорт|трансфер|добраться)|สนามบิน|เดินทาง|รถรับ|空港|送迎|行き方|공항|픽업|机场|接送|怎么去|हवाई अड्ड|एयरपोर्ट/iu,
	},
	{
		en: 'food', th: 'อาหาร',
		words: /\b(?:breakfast|lunch|dinner|food|restaurant|frühstück|essen\b|desayuno|comida|petit[\s-]déjeuner|repas|colazione|cena\b)|(?<!\p{L})(?:завтрак|ужин|еда|ресторан)|อาหาร|朝食|夕食|食事|조식|아침 식사|음식|早餐|晚餐|餐厅|नाश्ता|खाना/iu,
	},
	{
		en: 'a booking', th: 'การจอง',
		words: /\b(?:book|reserv|villa|room|night|stay|buch|zimmer|habitaci|réserv|chambre|prenot|camera|alloggi)|брон|(?<!\p{L})(?:номер|вилл)|จอง|ห้อง|วิลล่า|พัก|予約|部屋|宿泊|ヴィラ|예약|객실|숙박|빌라|预订|预定|房|别墅|बुक|कमर|विला/iu,
	},
];

/**
 * What a staff alert that leaves the app (push, email, LINE) may say about a chat: who, and the subject.
 * Never the guest's own words, which can hold health or identity details; those show after sign-in.
 */
export function helpAlertLine(guest: string | undefined, message: string | undefined, locale: 'en' | 'th') {
	const subject = message ? SUBJECTS.find(({ words }) => words.test(message.normalize('NFKC'))) : undefined;
	if (locale === 'th') return subject ? `${guest ? `คุณ ${guest} ` : 'แขก'}ถามเรื่อง${subject.th}` : `${guest ? `คุณ ${guest}` : 'มีแขก'}ต้องการความช่วยเหลือในแชต`;
	return subject ? `${guest ?? 'A guest'} asks about ${subject.en}.` : `${guest ?? 'A guest'} needs help in the chat.`;
}
