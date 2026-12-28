import type { MessageLanguage } from '../guestProfileOptions';

/** Every way to pick one of each: `every(['no more'], ['messages', 'texts'])`. '' leaves a part out. */
const every = (...parts: readonly (readonly string[])[]) => parts.reduce<string[]>((said, part) => said.flatMap((words) => part.map((word) => `${words} ${word}`)), ['']);

/**
 * The words with which a guest ends booking messages, when nothing else is in the message. A sentence with such a
 * word in it is an ordinary message: someone at the desk or the chat answers it.
 *
 * A phrase stands here only if nobody would answer an ordinary question with it. So these are left out: words
 * that also end a booking or a chat ("cancel", "end", 退订), that say "enough" (basta, хватит), "don't send it"
 * (送らないで, "не присылайте"), "no messages" (keine Nachrichten), "turn it off" (बंद करो) or "on the ground floor"
 * (baja). With "messages", "me" or "any more" beside them they are in.
 */
const WORDS: Record<MessageLanguage, () => readonly string[]> = {
	en: () => [
		'stop', 'stop it', 'stop all', 'stop this', 'stop whatsapp', 'stop sending', 'stop sending me', 'unsubscribe', 'unsubscribe me', 'opt out', 'opt me out', 'leave me alone', 'take me off your list', 'remove me from your list',
		...every(['stop', 'stop all', 'stop the', 'stop these', 'stop your', 'no more', 'i want no more', 'i dont want any more', 'i do not want any more', 'i dont want these', 'i do not want these'], ['messages', 'texts', 'updates', 'notifications', 'whatsapp messages', 'whatsapp updates']),
		...every(['stop sending', 'stop sending me', 'dont send me', 'do not send me'], ['', 'any', 'any more', 'more', 'the', 'these', 'all these'], ['messages', 'texts', 'updates', 'notifications', 'whatsapp messages']),
		...every(['stop'], ['messaging', 'texting', 'writing', 'writing to', 'contacting', 'bothering'], ['', 'me']),
		...every(['dont', 'do not', 'never'], ['message me', 'text me', 'write me', 'write to me', 'contact me', 'bother me'], ['', 'again', 'any more']),
	],
	th: () => [
		'หยุด', 'หยุดส่ง', 'หยุดข้อความ', 'เลิกส่ง', 'สต็อป', 'สต๊อป', 'สตอป',
		...every(['หยุด', 'เลิก', 'อย่า', 'ไม่ต้อง'], ['ส่งข้อความ', 'ส่งข้อความมา', 'ส่งข้อความหาฉัน', 'ส่งข้อความหาผม', 'ส่งข้อความมาหาฉัน', 'ส่งข้อความมาหาผม', 'ทักมา'], ['', 'อีก', 'แล้ว', 'อีกแล้ว', 'อีกต่อไป']),
		...every(['อย่า', 'ไม่ต้อง'], ['ส่งมา', 'ติดต่อมา'], ['อีก', 'อีกแล้ว', 'อีกต่อไป']),
		...every(['หยุด', 'เลิก', 'ไม่', 'ไม่ต้องการ', 'ไม่อยาก', 'ไม่ขอ', 'ขอไม่', 'ยกเลิก', 'ยกเลิกการ'], ['รับข้อความ', 'ได้รับข้อความ'], ['', 'อีก', 'แล้ว', 'อีกแล้ว', 'อีกต่อไป']),
	],
	'zh-CN': () => [
		'停止', '停止发送', '停止發送', '停止接收', '取消订阅', '取消訂閱', '别发了', '別發了',
		...every(['停止', '停止发', '停止发送', '停止接收', '不想收到', '不想再收到'], ['消息', '信息', '短信', '通知']), ...every(['停止', '停止發', '停止發送', '停止接收', '不想收到', '不想再收到'], ['訊息', '消息', '簡訊', '通知']),
		...every(['不要', '不要再', '别', '别再'], ['', '给我'], ['发', '发送'], ['消息', '信息', '短信', '通知'], ['', '了']), ...every(['不要', '不要再', '別', '別再'], ['', '給我'], ['發', '發送', '傳'], ['訊息', '消息', '簡訊', '通知'], ['', '了']),
		...every(['不要再', '别再'], ['发', '给我发', '联系我', '联络我', '打扰我'], ['', '了']), ...every(['不要再', '別再'], ['發', '給我發', '聯繫我', '聯絡我', '打擾我'], ['', '了']),
	],
	ja: () => [
		'停止', 'ストップ',
		...every(['配信', '通知', 'メッセージ', '連絡'], ['', 'を', 'は'], ['停止', '止めて', 'やめて']), ...every(['メッセージ', '通知'], ['', 'を', 'は'], ['送らないで', '送信しないで', '送ってこないで', '送るのをやめて', '送るのを止めて']),
		...every(['もう', 'これ以上', '二度と'], ['', 'メッセージ', 'メッセージを', 'メッセージは', '通知を'], ['送らないで', '送信しないで', '送ってこないで']), ...every(['もう', 'これ以上', '二度と'], ['連絡しないで', '連絡してこないで']),
		...every(['もう', 'これ以上'], ['メッセージは', '通知は'], ['いりません', 'いらない', '不要']),
	],
	ko: () => [
		'중지', '정지', '중단', '그만', '그만 보내', '그만 보내세요', '그만 보내주세요', '그만 보내줘', '연락 그만', '수신거부', '스톱', '스탑',
		...every(['', '이제', '더 이상', '더는', '다시는'], ['메시지', '메세지', '문자', '알림', '카톡'], ['', '를', '을', '는', '은'], ['중지', '중단', '그만', '그만 보내', '그만 보내세요', '그만 보내주세요', '그만 보내줘', '보내지 마', '보내지 마세요', '보내지 말아주세요', '안 받을래요', '받지 않겠습니다', '받고 싶지 않아요', '받고 싶지 않습니다']),
		...every(['이제', '더 이상', '더는', '다시는'], ['보내지', '연락하지'], ['마', '마세요', '말아주세요']),
	],
	ru: () => [
		'стоп', 'стоп сообщения', 'остановить', 'остановите', 'остановите сообщения', 'остановите рассылку', 'прекратить', 'прекратите', 'прекратите сообщения', 'прекратите рассылку', 'отписаться', 'отписка', 'отпишите меня', 'хватит сообщений', 'больше никаких сообщений', 'больше не присылайте',
		...every(['', 'больше'], ['', 'мне'], ['не пишите', 'не пиши'], ['', 'мне'], ['', 'больше']),
		...every(['хватит', 'прекратите', 'перестаньте', 'не надо мне', 'не надо больше', 'не нужно мне', 'не нужно больше'], ['', 'мне'], ['', 'больше'], ['писать'], ['', 'мне']),
		...every(['хватит', 'прекратите', 'перестаньте', 'не надо', 'не нужно'], ['', 'мне'], ['', 'больше'], ['присылать', 'отправлять', 'слать'], ['', 'мне'], ['сообщения']),
		...every(['', 'больше'], ['не'], ['присылайте', 'отправляйте', 'шлите', 'присылай', 'отправляй', 'шли'], ['', 'мне'], ['', 'больше'], ['сообщения', 'сообщений', 'уведомления', 'уведомлений']),
		...every(['не'], ['присылайте', 'отправляйте', 'шлите'], ['мне больше', 'мне больше ничего', 'мне ничего больше']), ...every(['', 'больше'], ['не беспокойте меня', 'не связывайтесь со мной'], ['', 'больше']),
	],
	de: () => [
		'stopp', 'stop bitte', 'bitte stop', 'stoppen', 'aufhören', 'abmelden', 'nicht mehr schreiben', 'nicht mehr anschreiben', 'mir nicht mehr schreiben', 'lassen sie mich in ruhe',
		...every(['nachrichten', 'alle nachrichten', 'benachrichtigungen'], ['abbestellen', 'stoppen', 'einstellen', 'beenden']), ...every(['hör auf', 'hört auf', 'hören sie auf'], ['', 'mir zu schreiben', 'mir nachrichten zu schicken', 'mir nachrichten zu senden']),
		...every(['', 'ich will', 'ich möchte', 'wir möchten'], ['keine', 'keine weiteren'], ['nachrichten', 'benachrichtigungen', 'updates', 'whatsapp', 'whatsapps', 'whatsapp nachrichten'], ['mehr', 'mehr senden', 'mehr schicken', 'mehr schreiben', 'mehr bekommen', 'mehr erhalten']),
		'keine weiteren nachrichten', 'keine weiteren updates',
		...every(['schreiben sie', 'senden sie', 'schicken sie', 'schreib', 'schick', 'schreibt', 'schickt'], ['mir', 'mir bitte', 'uns', 'uns bitte'], ['nicht mehr', 'nichts mehr', 'keine nachrichten', 'keine nachrichten mehr', 'keine weiteren nachrichten', 'keine updates mehr']),
		...every(['kontaktieren sie', 'kontaktiert', 'kontaktiere'], ['mich', 'mich bitte'], ['nicht mehr']),
	],
	fr: () => [
		'arrêt', 'arrêter', 'arrêtez', 'arrête', 'désabonner', 'me désabonner', 'désabonnez moi', 'désinscription', 'désinscrire', 'désinscrivez moi', 'ne plus recevoir', 'stop svp', 'stop merci', 'laissez moi tranquille',
		...every(['stop', 'stop aux', 'arrêtez les', 'arrêter les', 'arrête les', 'plus de', 'plus aucun', 'je ne veux plus de', 'arrêtez de menvoyer des', 'arrête de menvoyer des', 'ne menvoyez pas de'], ['message', 'messages', 'notifications', 'sms']),
		...every(['ne plus', 'je ne veux plus', 'je ne souhaite plus'], ['recevoir de', 'recevoir les', 'recevoir vos', 'recevoir aucun'], ['message', 'messages', 'notifications', 'sms']), ...every(['ne menvoyez plus', 'ne menvoie plus', 'ne plus menvoyer', 'ne nous envoyez plus'], ['', 'rien', 'de message', 'de messages', 'aucun message', 'de notifications']),
		...every(['ne mécrivez', 'ne mécris', 'ne nous écrivez', 'ne me contactez', 'ne me contacte', 'ne me dérangez'], ['plus', 'plus jamais']), ...every(['arrêtez de', 'arrêter de', 'arrête de', 'ne plus'], ['mécrire', 'nous écrire', 'me contacter', 'me déranger']),
	],
	es: () => [
		'parar', 'paren', 'detener', 'desuscribir', 'darme de baja', 'dar de baja', 'denme de baja', 'dame de baja', 'cancelar suscripción', 'stop por favor', 'déjenme en paz', 'no enviar más', 'no envíen más',
		...every(['parar', 'paren', 'detener', 'detengan'], ['', 'los'], ['mensajes', 'notificaciones']), ...every(['basta de', 'no más', 'no quiero', 'no quiero recibir', 'no deseo recibir', 'ya no quiero', 'ya no quiero recibir'], ['', 'más'], ['mensajes', 'notificaciones']),
		...every(['no', 'ya no'], ['me', 'nos'], ['escriban', 'escriba', 'escribas', 'escribáis', 'contacten', 'contacte', 'contactes', 'molesten', 'moleste', 'molestes'], ['', 'más', 'nunca más']),
		...every(['no', 'ya no'], ['', 'me', 'nos'], ['envíen', 'envíe', 'envíes', 'enviéis', 'enviar', 'manden', 'mande', 'mandes', 'mandéis', 'mandar'], ['', 'más'], ['mensajes', 'notificaciones']), ...every(['no me', 'no nos', 'ya no me'], ['envíen', 'envíe', 'envíes', 'manden', 'mande', 'mandes'], ['más', 'nada más', 'más nada']),
		...every(['dejen de', 'deje de', 'deja de', 'paren de'], ['escribirme', 'escribirnos', 'contactarme', 'molestarme', 'enviarme mensajes', 'mandarme mensajes', 'enviar mensajes', 'mandar mensajes']),
	],
	it: () => [
		'ferma', 'fermare', 'fermate', 'fermati', 'interrompi', 'stop per favore', 'smettere', 'smettete', 'smettetela', 'smettila', 'disiscrivimi', 'disiscrivetemi', 'disiscrivi', 'annulla iscrizione', 'lasciatemi in pace',
		...every(['ferma i', 'fermate i', 'interrompete i', 'basta', 'basta con i', 'niente più', 'non voglio più', 'non voglio più ricevere', 'non vorrei più ricevere', 'non desidero più ricevere'], ['messaggi', 'notifiche']),
		...every(['non'], ['scrivetemi', 'scriveteci', 'scrivermi', 'mi scrivete', 'mi scriva', 'mi scrivere', 'contattatemi', 'contattarmi', 'mi contattate', 'mi contatti', 'disturbatemi', 'mi disturbate'], ['', 'più', 'mai più']),
		...every(['non'], ['mandatemi', 'mandarmi', 'mi mandate', 'mi mandi', 'inviatemi', 'inviarmi', 'mi inviate', 'mi invii'], ['messaggi', 'più messaggi', 'altri messaggi', 'notifiche', 'più notifiche', 'più niente', 'più nulla']),
		...every(['smettete di', 'smettetela di', 'smettila di', 'smetti di', 'smetta di'], ['scrivermi', 'scriverci', 'contattarmi', 'disturbarmi', 'mandarmi messaggi', 'inviarmi messaggi', 'mandare messaggi', 'inviare messaggi']),
	],
	hi: () => [
		'रोकें', 'रोको', 'रोकिए', 'स्टॉप', 'roko', 'rokiye',
		...every(['', 'मुझे', 'अब', 'और', 'मुझे और', 'अब और', 'मुझे अब'], ['संदेश', 'मैसेज', 'मेसेज', 'नोटिफिकेशन'], ['रोकें', 'रोको', 'न भेजें', 'ना भेजें', 'मत भेजो', 'मत भेजें', 'मत भेजिए', 'मत भेजना', 'मत करो', 'मत करें', 'मत कीजिए']),
		...every(['', 'मुझे', 'अब', 'और', 'मुझे और', 'अब और', 'मुझे अब'], ['संदेश', 'मैसेज', 'मेसेज', 'नोटिफिकेशन'], ['', 'भेजना'], ['बंद करें', 'बंद करो', 'बंद कीजिए', 'बंद कर दो', 'बंद कर दें', 'बंद कर दीजिए']), ...every(['और', 'मुझे और', 'अब और'], ['संदेश', 'मैसेज', 'मेसेज'], ['नहीं चाहिए']),
		...every(['', 'mujhe', 'ab', 'aur', 'mujhe aur', 'ab aur'], ['message', 'messages', 'msg'], ['band karo', 'band karen', 'band kijiye', 'band kar do', 'bhejna band karo', 'mat bhejo', 'mat bhejiye', 'mat bhejna', 'mat karo']),
	],
};

/** Said around it, before or after, and more than once: a please, a thank you, a greeting. It changes nothing. */
const POLITE = [
	'hi', 'hello', 'hey', 'สวัสดี', '你好', '您好', 'こんにちは', '안녕하세요', 'привет', 'здравствуйте', 'hallo', 'guten tag', 'bonjour', 'hola', 'ciao', 'buongiorno', 'नमस्ते', 'thank you very much', 'vielen dank', 'muchas gracias', 'grazie mille',
	'please', 'pls', 'plz', 'now', 'immediately', 'thanks', 'thank you', 'thx', 'ครับ', 'ค่ะ', 'คะ', 'นะ', 'จ้า', 'หน่อย', 'ด้วย', 'เลย', 'เดี๋ยวนี้', 'กรุณา', 'โปรด', 'ช่วย', 'ขอบคุณ', '请', '請', '谢谢', '謝謝', '麻烦', '麻煩', '吧', '现在', '現在', '立即', '马上', '馬上',
	'して', 'ください', '下さい', 'お願いします', 'お願い', '今すぐ', 'ありがとう', 'です', '제발', '지금', '좀', '해주세요', '하세요', '해요', '요', '부탁드립니다', '부탁드려요', '감사합니다', 'пожалуйста', 'спасибо', 'сейчас', 'немедленно', 'bitte', 'danke', 'jetzt', 'sofort',
	'svp', 'sil vous plaît', 'sil vous plait', 'sil te plaît', 'merci', 'maintenant', 'por favor', 'gracias', 'ya', 'ahora', 'per favore', 'grazie', 'subito', 'adesso', 'कृपया', 'प्लीज़', 'प्लीज', 'धन्यवाद', 'अभी',
];

/** What an emoji is made of besides its picture (the mark that colours it, the key around it, what joins two), and spaces nobody sees. */
const UNSEEN = /[\p{Variation_Selector}\p{Me}\u200B-\u200D\u2060\uFEFF]/gu;
/** Pictures and signs. Some turn into letters when text is normalized: ™ into TM, ℹ into i. */
const SIGNS = /[\p{S}\p{Extended_Pictographic}]/gu;
/** Upper and lower case, full stops, quotes, spaces and the accents of Latin letters don't count: many people leave them out. The signs of other scripts do. */
const plain = (text: string) => text.replace(UNSEEN, '').normalize('NFKD').replace(/[\u0300-\u036F]/g, '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

/** What each phrase is: a stop, in which language, or only polite (null). Made when the first message comes in. */
let known: { phrases: Map<string, MessageLanguage | null>; longest: number } | undefined;
function knownPhrases() {
	if (known) return known;
	const phrases = new Map<string, MessageLanguage | null>(POLITE.map((word) => [plain(word), null]));
	for (const [language, words] of Object.entries(WORDS) as [MessageLanguage, () => readonly string[]][]) for (const word of words()) if (!phrases.get(plain(word))) phrases.set(plain(word), language);
	return known = { phrases, longest: Math.max(...[...phrases.keys()].map((word) => word.length)) };
}

type Stop = { language?: MessageLanguage };
/** Whether a text is made of the phrases above and nothing else, with a stop among them. `STOP` itself is no language's own. */
function onlyStops(said: string): Stop | null {
	const { phrases, longest } = knownPhrases();
	/** For each place that phrases reach without a gap: the stop said by then, null for only polite words. */
	const reached: (Stop | null | undefined)[] = [null];
	for (let from = 0; from < said.length; from++) {
		const before = reached[from];
		if (before === undefined) continue;
		for (let to = from + 1; to <= Math.min(said.length, from + longest); to++) {
			const word = said.slice(from, to), language = phrases.get(word);
			if (language === undefined) continue;
			const stop = before?.language || !language ? before : word === 'stop' ? before ?? {} : { language };
			if (!reached[to]?.language) reached[to] = stop ?? reached[to] ?? null;
		}
	}
	return said ? reached[said.length] ?? null : null;
}

/** Far longer than a few of them in a row. */
const LONGEST = 200;

/** Whether this whole message says stop; with the language it is in, except "STOP" itself, which every language uses. */
export function stopWord(text: string | undefined): Stop | null {
	if (!text || text.length > LONGEST) return null;
	const said = plain(text.replace(SIGNS, ''));
	// Letters that are signs themselves (Ⓢ Ⓣ Ⓞ Ⓟ) only show without taking signs out.
	const stop = onlyStops(said) ?? onlyStops(plain(text));
	// "Stopped?" is a question, in languages where stop has a second meaning. "Stop?" alone is not.
	return stop && said !== 'stop' && /[?？]/.test(text) ? null : stop;
}
