/**
 * Does an answer of the AI say that something was booked, paid, changed, cancelled or refunded? The AI's own words must never
 * say so: what was really done has the app's own words (./conciergeCopy). A refused answer is written again (concierge/turn).
 */

const COMPLETION_VERB = String.raw`(?:booked|confirmed|cancelled|canceled|rescheduled|refunded|created|made|reserved)`;
/** Honest English negatives such as "Nothing has been booked" or "the booking wasn't confirmed". */
const NEGATED_COMPLETION = new RegExp([
	String.raw`\b(?:nothing|none)\b(?:\s+(?:else|yet))?\s+(?:(?:has|have|is|was|were|will|had)\s+)?(?:(?:yet|been|be)\s+)*${COMPLETION_VERB}\b`,
	String.raw`\bno\s+(?:booking|reservation|appointment|payment|refund|cancellation|changes?)\s+(?:(?:has|have|is|was|were|will|had)\s+)?(?:(?:yet|been|be)\s+)*${COMPLETION_VERB}\b`,
	String.raw`\b(?:has|have|had|is|are|was|were|did|do|does)\s*(?:not|n['’]t)\s+(?:(?:yet|been|be|already)\s+)*${COMPLETION_VERB}\b`,
	String.raw`\b(?:isn|aren|wasn|weren|hasn|haven|hadn|didn|won)['’]t\s+(?:(?:yet|been|be|already)\s+)*${COMPLETION_VERB}\b`,
	String.raw`\b(?:not|never)\s+(?:(?:yet|been|be|already)\s+)*${COMPLETION_VERB}\b`
].join('|'), 'giu');

const COMPLETION_REVERSAL = /\b(?:except|besides|other\s+than|apart\s+from|aside\s+from|save\s+for|false|untrue|incorrect|wrong|not\s+true)\b/iu;

/** The guest's own booking, or something "we" did: never read as "those dates are taken". */
const OWN_TRANSACTION = /\b(?:your|yours|you['’](?:re|ve)|you\s+(?:are|have)|for\s+you|I|we|I['’]ve|we['’]ve|(?:booked|reserved)\s+instead|as\s+(?:you\s+)?(?:asked|requested|wanted|agreed|discussed)|all\s+set|congratulations|(?:good|great)\s+news)\b|คุณ|ท่าน(?!อื่น)|ลูกค้า(?=ของเรา)|ให้แล้ว|เรียบร้อย|สำเร็จ|ยืนยัน|ตามที่|ตามคำขอ|고객님|회원님|귀하|확정|성공|대로/iu;
const TAKEN_EN = /\b(?:is|are|was|were|has|have|been|get|gets)\s+(?:(?:already|fully|completely|all|currently|unfortunately|been)\s+)*(?:booked|reserved)\b/iu;
/** Next to "booked", so a "sorry" or "other dates" elsewhere in the reply cannot excuse a false "it's booked". */
const TAKEN_CUE_EN = /\b(?:already|fully|completely)\s+(?:been\s+)?(?:booked|reserved)\b|\b(?:booked|reserved)\s+(?:up|out)\b|\b(?:unfortunately|sorry),?\s+(?!for\b|about\b|to\b)(?:(?!\b(?:so|as|since|because|therefore|now)\b)[^,:—–]){0,60}\b(?:booked|reserved)\b|\b(?:booked|reserved)(?:\s+(?:for|on|from)\s+[^,]{1,40})?,?\s+(?:so\s+)?(?:it\s+is|it['’]s|they\s+are|they['’]re)\s+(?:unavailable|not\s+available|no\s+longer\s+available)\b|\b(?:another|other)\s+guests?\s+(?:has|have)\b|\bsomeone\s+else\s+has\b/iu;
const TAKEN_TH = /ถูกจอง(?:ไป|เต็ม|โดย)|มี(?:คน|ผู้|ลูกค้า|แขก)(?:อื่น)?(?:ท่านอื่น)?จอง|จองเต็ม/u;
/** "ถูกจองแล้ว" alone could be meant as a confirmation; what follows ("แต่ Garden Suite ยังว่าง", "ไม่ว่าง") tells. */
const TAKEN_TH_THEN_FREE = /ถูกจอง[^!?\n]{0,60}(?:แต่[^!?\n]{0,60}ว่าง|ไม่ว่าง)/u;
const TAKEN_KO = /(?:이미|다른\s*(?:고객|손님)).{0,20}예약|예약\s*(?:이\s*)?(?:마감|꽉)/u;
const TAKEN_CUE_KO = /다른\s*(?:고객|손님)|날짜|기간|시간대|불가|마감|꽉|어렵|없(?:습니다|어요|지만|으며)|빌라|스위트|villa|suite/iu;

/** "Pool Villa is already booked for Oct 10–12" says a villa is taken; it claims nothing about the guest's booking. */
function saysTaken(clause: string, content: string) {
	const byOthers = /\b(?:booked|reserved)\s+by\s+(?:another|other|someone)\b/iu.test(clause);
	if (OWN_TRANSACTION.test(clause) && !byOthers) return false;
	if (TAKEN_EN.test(clause)) return byOthers || TAKEN_CUE_EN.test(clause);
	return TAKEN_TH.test(clause) || (/ถูกจอง/u.test(clause) && TAKEN_TH_THEN_FREE.test(content)) || (TAKEN_KO.test(clause) && TAKEN_CUE_KO.test(clause));
}

const PAYMENT_CONDITION = String.raw`(?:once|as\s+soon\s+as|only\s+(?:when|after))\s+(?:(?:the|your|you|we|it|full|have|receive|has|is)\s+)*(?:deposit|payment|balance|pay|paid|reply|confirm)\b`;
/**
 * What will happen after a payment or a yes: "is confirmed once the deposit is paid", "once you pay, your booking is
 * confirmed". Only the completion tied to the condition is excused, and never something "we" already did.
 */
const FUTURE_COMPLETION = new RegExp([
	String.raw`\b(?:is|are|be|gets?)\s+(?:(?:only|then|fully)\s+)*(?:booked|confirmed|reserved)\s+${PAYMENT_CONDITION}`,
	String.raw`^\W*(?:(?:so|then)\s+)?${PAYMENT_CONDITION}(?:\s+(?:is|has|been|paid|received|arrives?|it|the|your|deposit)\b)*\s*,?\s*(?:your|the)\s+(?:\w+\s+){1,3}(?:is|are)\s+(?:(?:then|fully|automatically)\s+)*(?:booked|confirmed|reserved)\b`,
].join('|'), 'giu');

/** Not "once we have received your deposit". */
const NOT_A_CONDITION = String.raw`(?<!\b(?:once|after|when|until|if|before|as\s+soon\s+as)\s+)`;
/** Words that say it was done. Thai and Korean use them for prices and conditions too; those answers are written again (concierge/turn). */
const COMPLETION_EN = new RegExp([
	String.raw`(?:^|[,:])\s*(?:booked|confirmed|cancelled|canceled|rescheduled|refunded|success)\s*$`,
	String.raw`\b(?:is|are|was|were|has|have|already|successfully|now|just)\s+(?:been\s+)?(?:booked|confirmed|cancelled|canceled|rescheduled|refunded|created)\b`,
	String.raw`\b(?:I|we)(?:['’]ve|\s+have)?\s+(?:(?:now|just|already|successfully|also)\s+)*(?:booked|confirmed|cancelled|canceled|rescheduled|refunded|reserved)\b`,
	String.raw`${NOT_A_CONDITION}\b(?:I|we)(?:['’]ve|\s+have)?\s+(?:(?:now|just|already|successfully|also)\s+)*(?:received|processed|completed|made|placed|issued)\s+(?:your|the|a)\s+(?:\w+\s+){0,2}(?:booking|reservation|payment|deposit|transfer|refund|cancellation)\b`,
	String.raw`\b(?:booking|reservation|appointment|payment)\s+(?:booked|confirmed|cancelled|canceled|rescheduled|refunded|created)\b`,
	String.raw`\byou(?:['’]re|\s+are)\s+all\s+(?:booked|confirmed)\b`,
	String.raw`\ball\s+(?:booked|confirmed|reserved)\s+for\s+you\b`,
].join('|'), 'iu');
/** Not the condition ("once your payment has been received") and not "no payment has been received". */
const PAYMENT_DONE_EN = /(?<!\b(?:once|after|when|until|if|as\s+soon\s+as)\s+(?:\w+\s+){0,2})(?<!\bno\s+)\b(?:payment|deposit|refund)\s+(?:(?:has\s+been|was)\s+)?(?:received|issued)\b/iu;
const COMPLETION_TH = /(?:ยืนยัน|จอง|ยกเลิก|คืนเงิน|เงินคืน|ชำระ|โอนเงิน|มัดจำ).*(?:แล้ว|เรียบร้อย|สำเร็จ)/u;
/** "ยังไม่ได้จอง", "จองไม่ได้แล้ว": only what the "not" belongs to is honest, not the rest of the sentence. */
const NEGATED_TH = /ไม่(?:ได้|เคย|มี|ถูก|สามารถ)*\s*(?:รับ|ทำ|ดำเนินการ|มี)?\s*(?:การ)?(?:จอง|ยืนยัน|ยกเลิก|คืนเงิน|เงินคืน|ชำระ|โอน|มัดจำ)(?:การจอง|เงิน)?|(?:จอง|ยืนยัน|ยกเลิก|ชำระ|โอน|คืนเงิน)(?:เงิน)?ไม่(?:ได้|สำเร็จ|ผ่าน)(?:แล้ว)?/gu;
const COMPLETION_KO = /예약.*(?:완료|확정(?:되었습니다|됐습니다|입니다))|(?:결제|입금|환불).*완료|취소.*(?:완료|되었습니다)|(?:예약|확정|취소|환불|결제)(?:을|를|이|가)?\s*(?:했|하였|됐|되었|해\s*드렸)(?:습니다|어요)/u;
/** "15:00 น.", "ก.พ.": the full stop of an abbreviation, where the same sentence goes on. */
const ABBREVIATION_STOP_TH = /(?<=[\s\d.][ก-ฮ]{1,2})\.(?=\s*(?:ถึง|เวลา|ให้|ไว้|แล้ว|เรียบร้อย|สำเร็จ|สำหรับ|จำนวน|วันที่|[ก-ฮ]{1,2}\.|\d))/gu;

/**
 * The site's other languages, one rule for all: in one part of a sentence, a word for booking, payment or cancellation next to
 * one for "done", and no "not", "if" or "when" there. Strict on purpose, as a refused honest answer is only written again.
 */
const words = (list: string) => String.raw`(?<![\p{L}\p{M}])(?:${list})(?![\p{L}\p{M}])`;
/** `done` words, at most two others between them and the helping verb before them. */
const withHelp = (help: string, done: string) => String.raw`${words(help)}\s+(?:[\p{L}\p{M}\d'’-]+\s+){0,2}${words(done)}`;
const OTHER_LANGUAGES = [
	{ // German puts the verb last: "Ihre Zahlung ist heute bei uns eingegangen".
		done: [String.raw`${words('ist|sind|wurden?|habe|haben|hat')}.*${words('gebucht|umgebucht|reserviert|bestätigt|storniert|erstattet|bezahlt|abgeschlossen')}`,
			String.raw`${words(String.raw`(?:an|rück)?zahlung|kaution|geld|erstattung`)}.*${words('eingegangen|erhalten|angekommen|veranlasst')}`, String.raw`^[^\p{L}]*${words('gebucht|reserviert|bestätigt|storniert|erstattet|bezahlt')}[^\p{L}]*$`,
			String.raw`${words('buchung|reservierung|zahlung')}\s+(?:erfolgreich|${words('bestätigt|abgeschlossen|storniert|erhalten')})`],
		not: String.raw`${words('nicht|nichts|keine?[nmrs]?|erst|wenn|falls|sobald|sofern|nachdem|bevor|ob')}|${words('bis')}(?!\s*(?:zum\s*)?\d)`,
	},
	{ // French
		done: [withHelp('est|sont|été|ai|avons|a|ont', '(?:réservé|confirmé|annulé|remboursé|payé|reporté|validé|enregistré|finalisé)e?s?'), String.raw`${words('reçu|encaissé')}\s+(?:votre|ton|le|la)\s+(?:paiement|acompte|dépôt|virement)`,
			String.raw`${words('réservation|paiement|acompte|annulation|remboursement')}\s+(?:bien\s+)?${words('(?:confirmé|effectué|validé|annulé|enregistré|remboursé)e?|reçue?')}`, String.raw`^[^\p{L}]*${words('(?:réservé|confirmé|annulé|remboursé|payé)e?')}[^\p{L}]*$`],
		not: String.raw`(?<![\p{L}])n['’]|${words(String.raw`ne|pas|rien|aucune?|jamais|si|quand|lorsque|une\s+fois|dès|après|avant|sauf`)}`,
	},
	{ // Spanish
		done: [withHelp('está|están|queda|quedan|quedó|sido|he|hemos|ha|han|fue|ya', '(?:reservad|confirmad|cancelad|anulad|reembolsad|pagad|cambiad|completad|realizad|hech)[oa]s?'), words('reservé|confirmé|cancelé|anulé|reembolsé'),
			String.raw`${words('recibido|recibimos')}\s+(?:su|tu|el)\s+(?:pago|depósito|anticipo)`, String.raw`${words('reserva|pago|depósito|cancelación|reembolso')}\s+${words('(?:confirmad|realizad|completad|recibid|cancelad|hech)[oa]')}`,
			String.raw`^[^\p{L}]*${words('(?:reservad|confirmad|cancelad|reembolsad|pagad)[oa]')}[^\p{L}]*$`],
		not: words(String.raw`no|nada|ning[uú]n[ao]?|nunca|si|cuando|una\s+vez|después|hasta|tras|en\s+cuanto|antes`),
	},
	{ // Italian
		done: [withHelp('è|sono|stat[oaei]|ho|abbiamo|risulta', '(?:prenotat|confermat|cancellat|annullat|rimborsat|pagat|spostat|completat|effettuat)[oaie]'), String.raw`${words('ricevuto')}\s+(?:(?:il|la|l['’])\s*)?(?:(?:suo|sua|tuo|tua)\s+)?(?:pagamento|caparra|acconto|deposito)`,
			String.raw`${words('prenotazione|pagamento|cancellazione|rimborso|acconto')}\s+${words('(?:confermat|effettuat|completat|ricevut|annullat)[oa]')}`, String.raw`^[^\p{L}]*${words('(?:prenotat|confermat|cancellat|annullat|rimborsat|pagat)[oa]')}[^\p{L}]*$`],
		not: words(String.raw`non|nulla|niente|nessun[ao]?|mai|se|quando|una\s+volta|dopo|appena|finché|prima`),
	},
	{ // Russian: these forms say "done" by themselves.
		done: [words('заброниров(?:ал[аи]?|ан[аоы]?)|подтвержд[её]н[аоы]?|подтвердил[аи]?|отменил[аи]?|отмен[её]н[аоы]?|возвращен[аоы]?|возвращён|вернул[аи]?|оплачен[аоы]?|перен[её]с(?:л[аи])?|перенесен[аоы]?|перенесён|оформлен[аоы]?|оформил[аи]?'),
			String.raw`(?:оплат|плат[её]ж|депозит|предоплат)\p{L}*\s+(?:\p{L}+\s+)?${words('получен[аоы]?|прош(?:ла|[её]л)|зачислен[аоы]?')}`, String.raw`${words('получил[аи]?')}\s+(?:\p{L}+\s+)?(?:оплат|плат[её]ж|депозит|предоплат)`],
		not: words('не|нет|ничего|если|когда|после|пока|чтобы|до'),
	},
	{ // Hindi
		done: [String.raw`(?:बुक|आरक्ष|आरक्षित|रद्द|रिफंड|भुगतान|जमा|कन्फर्म|पुष्टि|पक्क).*(?:हो\s*(?:गई|गया|गए|चुक)|कर\s*(?:दी|दिया|दिए|चुक|ली|लिया)|मिल\s*(?:गई|गया|चुक)|(?:की|किया)\s*(?:गई|गया|जा\s*चुक)|(?:कन्फर्म|पक्की|पक्का)\s*है)`],
		not: String.raw`नहीं|अगर|यदि|जब|बाद|होने\s*पर|एक\s*बार|तक`,
	},
	{ // Japanese
		done: [String.raw`(?:予約(?!状況|可能|カード|料金|サイト)|キャンセル(?!料|ポリシー)|取り?消し|返金|払い?戻し|支払い?|決済|入金|デポジット|手付金|日程変更|日付変更).*(?:(?:しま|致しま|いたしま|されま|なりま|できま|取れま|りま)した(?!ら)|完了(?!後|次第|す|し(?:まし)?たら|まで|画面|メール)|済み(?:です|でございます)|確定(?:です|して(?:います|おります)|済み))`, '(?:お取り|手配)(?:いた)?し(?:ました(?!ら)|ております)'],
		not: String.raw`ません|ない|まだ|場合|もし|次第|までは?$`,
	},
	{ // Chinese, simplified and traditional
		done: [String.raw`(?:已[经經]?|成功)[^,，]{0,12}(?:预订|預訂|预定|預定|预约|預約|订好|訂好|确认|確認|取消|退款|退还|退還|付款|支付|收到|改期)`,
			String.raw`(?:预订|預訂|预定|預定|预约|預約|订单|訂單|取消|退款|付款|支付|定金|押金|改期)[^,，]{0,15}(?:已[经經]?(?!包|含|计|計|扣|优惠|優惠|满|滿|被)|成功|完成|好了|生效)`, '[订訂](?:好|上)了'],
		not: '未|没|沒|不|尚|无法|無法|后|後|如果|若|一旦|是否|之前|以前',
	},
].map(({ done, not }) => ({ done: new RegExp(done.join('|'), 'iu'), not: new RegExp(not, 'iu') }));

const claimsElsewhere = (content: string) =>
	// "10. bis 12. Februar": a German day ends no sentence.
	content.replace(/(?<=\d)\.(?=\s+\p{L})/gu, '').split(/(?:[.!?;,\n。！？；：，、।]|:(?!\d))+/u).some(part => OTHER_LANGUAGES.some(({ done, not }) => done.test(part) && !not.test(part)));

/** Detect positive completion assertions about the guest's booking, preserving guidance, taken dates and honest negatives. */
export function hasTransactionCompletionClaim(content: string) {
	// Read twice, as it stands and with those sentences whole: neither reading may hide what the other one shows.
	return [content, content.replace(ABBREVIATION_STOP_TH, '')].flatMap(text => text.split(/[.!?;\n]+|\b(?:but|and)\b|แต่|และ|하지만/iu)).some(rawClause => {
		// "No booking has been confirmed except yours" or "It is false that nothing was booked" reverse the negative: keep them whole.
		const clause = COMPLETION_REVERSAL.test(rawClause) ? rawClause : rawClause.replace(NEGATED_COMPLETION, ' ').replace(FUTURE_COMPLETION, ' ');
		if (saysTaken(clause, content)) return false;
		if (COMPLETION_EN.test(clause) || PAYMENT_DONE_EN.test(clause) || COMPLETION_TH.test(clause.replace(NEGATED_TH, ' '))) return true;
		return !/않|아직/u.test(clause) && COMPLETION_KO.test(clause);
	}) || claimsElsewhere(content);
}
