import type { MessageLanguage } from '../guestProfileOptions';

/**
 * The words with which a guest ends booking messages, when they are the whole message. A sentence with such a
 * word in it is an ordinary message: someone at the desk or the chat answers it. Words that people also use to
 * end a booking or a chat ("cancel", "end", "no") are left out.
 */
const WORDS: Record<MessageLanguage, readonly string[]> = {
	en: ['stop', 'stop it', 'stop please', 'please stop', 'stop all', 'stop messages', 'stop the messages', 'stop these messages', 'stop sending messages', 'stop whatsapp', 'stop whatsapp updates', 'stop updates', 'unsubscribe', 'opt out', 'no more messages', 'do not message me', 'dont message me'],
	th: ['หยุด', 'หยุดส่ง', 'หยุดส่งข้อความ', 'หยุดข้อความ', 'หยุดรับข้อความ', 'เลิกส่ง', 'เลิกส่งข้อความ', 'ไม่ต้องส่งข้อความ', 'ไม่ต้องส่งแล้ว', 'ไม่รับข้อความ', 'สต็อป', 'สต๊อป', 'สตอป', 'ยกเลิกการรับข้อความ', 'ยกเลิกรับข้อความ'],
	'zh-CN': ['停', '停止', '停止发送', '停止发送消息', '停止消息', '停止接收', '停止接收消息', '不要再发', '不要再发了', '别再发了', '别发了', '不要发消息', '退订', '取消订阅'],
	ja: ['停止', '配信停止', '配信を停止', '通知停止', '通知を停止', 'メッセージ停止', 'ストップ', 'やめて', 'やめてください', '送らないで', '送らないでください', 'もう送らないで', 'もう送らないでください'],
	ko: ['중지', '정지', '중단', '그만', '그만 보내세요', '그만 보내주세요', '메시지 중지', '알림 중지', '수신거부', '수신 거부', '스톱', '스탑', '보내지 마세요', '메시지 보내지 마세요'],
	ru: ['стоп', 'остановить', 'остановите', 'хватит', 'прекратить', 'прекратите', 'отписаться', 'отписка', 'не пишите', 'не пишите мне', 'не присылайте', 'не присылайте сообщения', 'больше не пишите'],
	de: ['stopp', 'stop bitte', 'stopp bitte', 'bitte stop', 'bitte stopp', 'stoppen', 'bitte stoppen', 'aufhören', 'bitte aufhören', 'abmelden', 'abbestellen', 'keine nachrichten', 'keine nachrichten mehr', 'bitte keine nachrichten mehr', 'keine whatsapp mehr'],
	fr: ['arrêt', 'arrêter', 'arrêtez', 'arrête', 'arret', 'arreter', 'arretez', 'stop svp', 'stop merci', 'désabonner', 'desabonner', 'me désabonner', 'désinscription', 'désinscrire', 'plus de messages', 'plus de message', 'ne plus recevoir', 'ne plus recevoir de messages'],
	es: ['parar', 'pare', 'para', 'paren', 'basta', 'alto', 'stop por favor', 'baja', 'darme de baja', 'dar de baja', 'no más mensajes', 'no mas mensajes', 'no enviar', 'no enviar más', 'no envíen más', 'no me envíen más mensajes', 'cancelar suscripción', 'detener', 'desuscribir'],
	it: ['ferma', 'fermare', 'fermate', 'fermati', 'basta', 'stop per favore', 'smettere', 'smettete', 'smettila', 'disiscrivimi', 'disiscrivi', 'annulla iscrizione', 'cancellami', 'niente messaggi', 'niente più messaggi', 'basta messaggi', 'non scrivetemi più', 'interrompi'],
	hi: ['रोकें', 'रोको', 'रोकिए', 'बंद करें', 'बंद करो', 'बंद कीजिए', 'बंद', 'स्टॉप', 'संदेश बंद करें', 'मैसेज बंद करें', 'संदेश न भेजें', 'मैसेज मत भेजो', 'band karo', 'roko'],
};

/** Upper and lower case, full stops, quotes, emoji and spaces around the word don't count. Accents and vowel signs do. */
function plain(text: string): string {
	return text.normalize('NFKC').toLowerCase().replace(/['’`´]/gu, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

const LANGUAGE_OF = new Map<string, MessageLanguage>();
for (const [language, words] of Object.entries(WORDS) as [MessageLanguage, readonly string[]][]) for (const word of words) if (!LANGUAGE_OF.has(plain(word))) LANGUAGE_OF.set(plain(word), language);
/** The longest one is far shorter: anything beyond is a sentence. */
const LONGEST = 60;

/** Whether this whole message says stop; with the language it is in, except "STOP" itself, which every language uses. */
export function stopWord(text: string | undefined): { language?: MessageLanguage } | null {
	if (!text || text.length > LONGEST) return null;
	const said = plain(text), language = LANGUAGE_OF.get(said);
	if (said === 'stop') return {};
	// "Closed?" and "enough?" are questions, in languages where stop has a second meaning.
	return language === undefined || /[?？]/.test(text) ? null : { language };
}
