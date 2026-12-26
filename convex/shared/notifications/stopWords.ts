import type { MessageLanguage } from '../guestProfileOptions';

/**
 * The words with which a guest ends booking messages, when they are the whole message. A sentence with such a
 * word in it is an ordinary message: someone at the desk or the chat answers it.
 *
 * A word stands here on its own only if nobody would answer an ordinary question with it. So these are left out:
 * words that also end a booking or a chat ("cancel", "end", 退订), that say "enough" (basta, хватит), "don't"
 * (やめて, "не присылайте"), "turn it off" (बंद करो) or "on the ground floor" (baja). With "messages" beside them they are in.
 */
const WORDS: Record<MessageLanguage, readonly string[]> = {
	en: ['stop', 'stop it', 'stop all', 'stop messages', 'stop all messages', 'stop the messages', 'stop these messages', 'stop sending messages', 'stop sending me messages', 'stop messaging', 'stop messaging me', 'stop texting me', 'stop writing to me', 'stop contacting me',
		'stop whatsapp', 'stop whatsapp messages', 'stop whatsapp updates', 'stop updates', 'stop the updates', 'stop notifications', 'unsubscribe', 'unsubscribe me', 'opt out', 'opt me out', 'no more messages', 'no more updates', 'do not message me', 'dont message me'],
	th: ['หยุด', 'หยุดส่ง', 'หยุดส่งข้อความ', 'หยุดข้อความ', 'หยุดรับข้อความ', 'เลิกส่ง', 'เลิกส่งข้อความ', 'ไม่ต้องส่งข้อความ', 'ไม่ต้องส่งข้อความแล้ว', 'ไม่รับข้อความ', 'สต็อป', 'สต๊อป', 'สตอป', 'ยกเลิกการรับข้อความ', 'ยกเลิกรับข้อความ'],
	'zh-CN': ['停止', '停止发送', '停止发送消息', '停止发消息', '停止消息', '停止接收', '停止接收消息', '不要再发', '不要再发了', '别再发了', '别发了', '不要发消息', '不要再发消息', '取消订阅',
		'停止發送', '停止發送訊息', '停止發送消息', '停止發訊息', '停止訊息', '停止接收訊息', '不要再發', '不要再發了', '別再發了', '別發了', '不要發訊息', '不要再發訊息', '取消訂閱'],
	ja: ['停止', '配信停止', '配信を停止', '通知停止', '通知を停止', '通知を止めて', 'メッセージ停止', 'メッセージを停止', 'メッセージを止めて', 'ストップ', 'もう送らないで', 'メッセージを送らないで', 'もうメッセージを送らないで'],
	ko: ['중지', '정지', '중단', '그만', '그만 보내', '그만 보내세요', '그만 보내주세요', '메시지 중지', '메시지 중단', '메시지 그만', '메시지 그만 보내세요', '메시지 그만 보내주세요', '알림 중지', '수신거부', '스톱', '스탑', '메시지 보내지 마세요', '더 이상 보내지 마세요'],
	ru: ['стоп', 'стоп сообщения', 'остановить', 'остановите', 'остановите сообщения', 'прекратить', 'прекратите', 'прекратите писать', 'отписаться', 'отписка', 'отпишите меня', 'не пишите', 'не пишите мне', 'не присылайте сообщения', 'больше не присылайте', 'больше не присылайте сообщения', 'больше не пишите', 'хватит писать', 'хватит сообщений'],
	de: ['stopp', 'stop bitte', 'bitte stop', 'stoppen', 'aufhören', 'abmelden', 'nachrichten abbestellen', 'nachrichten stoppen', 'keine nachrichten mehr', 'keine nachrichten mehr senden', 'keine whatsapp mehr', 'nicht mehr schreiben'],
	fr: ['arrêt', 'arrêter', 'arrêtez', 'arrête', 'arret', 'arreter', 'arretez', 'arrêtez les messages', 'arrêter les messages', 'arrêtez de mécrire', 'stop svp', 'stop merci', 'stop messages', 'désabonner', 'desabonner', 'me désabonner', 'désabonnez moi', 'désinscription', 'désinscrire', 'plus de messages', 'plus de message', 'ne plus recevoir', 'ne plus recevoir de messages'],
	es: ['parar', 'paren', 'stop por favor', 'parar mensajes', 'paren los mensajes', 'basta de mensajes', 'darme de baja', 'dar de baja', 'denme de baja', 'no más mensajes', 'no mas mensajes', 'no enviar más', 'no enviar más mensajes', 'no envíen más', 'no envíen más mensajes', 'no me envíen más mensajes', 'cancelar suscripción', 'detener', 'desuscribir'],
	it: ['ferma', 'fermare', 'fermate', 'fermati', 'fermate i messaggi', 'stop per favore', 'smettere', 'smettete', 'smettila', 'smettete di scrivermi', 'disiscrivimi', 'disiscrivi', 'annulla iscrizione', 'niente più messaggi', 'basta messaggi', 'non scrivetemi più', 'interrompi'],
	hi: ['रोकें', 'रोको', 'रोकिए', 'स्टॉप', 'संदेश बंद करें', 'संदेश बंद करो', 'मैसेज बंद करें', 'मैसेज बंद करो', 'मैसेज बंद कीजिए', 'मैसेज भेजना बंद करें', 'मैसेज भेजना बंद करो', 'संदेश भेजना बंद करें', 'संदेश न भेजें', 'मैसेज मत भेजो', 'message band karo', 'roko'],
};

/** Said around it, before or after, and more than once: it changes nothing. None is made of two others. */
const POLITE = [
	'please', 'pls', 'plz', 'now', 'immediately', 'thanks', 'thank you', 'thx', 'ครับ', 'ค่ะ', 'คะ', 'นะ', 'จ้า', 'หน่อย', 'ด้วย', 'เลย', 'เดี๋ยวนี้', 'กรุณา', 'โปรด', 'ช่วย', 'ขอบคุณ', '请', '請', '谢谢', '謝謝', '麻烦', '麻煩', '吧', '现在', '現在', '立即', '马上', '馬上',
	'して', 'ください', '下さい', 'お願いします', 'お願い', '今すぐ', 'ありがとう', 'です', '제발', '지금', '좀', '해주세요', '하세요', '해요', '요', '부탁드립니다', '부탁드려요', '감사합니다', 'пожалуйста', 'спасибо', 'сейчас', 'немедленно', 'bitte', 'danke', 'jetzt', 'sofort',
	'svp', 'sil vous plaît', 'sil vous plait', 'sil te plaît', 'merci', 'maintenant', 'por favor', 'gracias', 'ya', 'ahora', 'per favore', 'grazie', 'subito', 'adesso', 'कृपया', 'प्लीज़', 'प्लीज', 'धन्यवाद', 'अभी',
];

/** What an emoji is made of besides its picture (the mark that colours it, the key around it, what joins two), and spaces nobody sees. */
const UNSEEN = /[\p{Variation_Selector}\p{Me}\u200B-\u200D\u2060\uFEFF]/gu;
/** Upper and lower case, full stops, quotes, emoji and spaces don't count. Accents and vowel signs do. */
const plain = (text: string) => text.replace(UNSEEN, '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

const LANGUAGE_OF = new Map<string, MessageLanguage>();
for (const [language, words] of Object.entries(WORDS) as [MessageLanguage, readonly string[]][]) for (const word of words) if (!LANGUAGE_OF.has(plain(word))) LANGUAGE_OF.set(plain(word), language);
const anyOf = (words: Iterable<string>) => [...words].sort((a, b) => b.length - a.length).join('|');
const nice = `(?:${anyOf(POLITE.map(plain))})*?`;
/** One of the words, also twice, with or without a "please". */
const STOP = new RegExp(`^${nice}(${anyOf(LANGUAGE_OF.keys())})(?:${nice}\\1)*${nice}$`, 'u');
/** The longest one is far shorter: anything beyond is a sentence. */
const LONGEST = 60;

/** Whether this whole message says stop; with the language it is in, except "STOP" itself, which every language uses. */
export function stopWord(text: string | undefined): { language?: MessageLanguage } | null {
	if (!text || text.length > LONGEST) return null;
	const said = plain(text), word = STOP.exec(said)?.[1];
	if (word === undefined) return null;
	// "Stopped?" is a question, in languages where stop has a second meaning. "Stop?" alone is not.
	if (said !== 'stop' && /[?？]/.test(text)) return null;
	return word === 'stop' ? {} : { language: LANGUAGE_OF.get(word) };
}
