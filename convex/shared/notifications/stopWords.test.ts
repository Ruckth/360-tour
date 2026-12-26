import { describe, expect, it } from 'vitest';
import { stopWord } from './stopWords';

describe('stopWord', () => {
	it.each([
		'STOP', 'stop', 'Stop.', ' stop ', '“STOP”', 'STOP!!!', 'ＳＴＯＰ', 'stop 🙏', '*STOP*', 'stop\n', 'Stop?',
		// Emoji that carry marks of their own: a colour, a key, a skin tone, two joined to one.
		'STOP ⛔️', 'STOP ❤️', 'STOP ‼️', '🛑 STOP 🛑', 'STOP ✋🏽', 'STOP 🙅🏻‍♀️', '⛔️STOP⛔️', 'S\u200BTOP', 'STOP\uFE0F',
		'STOP STOP', 'stop, stop, stop!', 'STOPSTOP', 'stop now', 'please stop', 'stop please', 'Stop please stop', 'Please stop now, thank you', 'stop danke',
	])('%j is a stop in any language', (text) => { expect(stopWord(text)).toEqual({}); });
	it.each([
		['Don’t message me!', 'en'], ['Unsubscribe', 'en'], ['stop messaging me', 'en'], ['Please stop messaging me now', 'en'], ['Unsubscribe me please 🙏🏼', 'en'],
		['หยุด', 'th'], ['หยุดครับ', 'th'], ['หยุดค่ะ', 'th'], ['หยุด นะคะ', 'th'], ['กรุณาหยุดส่งข้อความ', 'th'], ['หยุดหยุด', 'th'],
		['停止', 'zh-CN'], ['请停止发送', 'zh-CN'], ['停止發送', 'zh-CN'], ['請停止發送訊息，謝謝', 'zh-CN'], ['不要再發了', 'zh-CN'], ['取消订阅。', 'zh-CN'],
		['配信停止', 'ja'], ['配信を停止してください', 'ja'], ['ストップ', 'ja'], ['もう送らないでください', 'ja'],
		['수신 거부', 'ko'], ['그만!', 'ko'], ['중지해 주세요', 'ko'], ['메시지 그만 보내세요', 'ko'],
		['СТОП', 'ru'], ['стоп пожалуйста', 'ru'], ['Стоп, стоп', 'ru'], ['Пожалуйста, отпишите меня', 'ru'],
		['Stopp', 'de'], ['Stopp bitte', 'de'], ['Bitte stop', 'de'], ['Bitte keine Nachrichten mehr.', 'de'], ['ARRÊT', 'fr'], ['Arrêtez !', 'fr'], ['Arrêtez s’il vous plaît', 'fr'], ['Stop, merci', 'fr'],
		['No más mensajes', 'es'], ['Por favor, no más mensajes', 'es'], ['Parar ya', 'es'], ['Fermate', 'it'], ['Basta messaggi, grazie', 'it'], ['रोकें', 'hi'], ['कृपया मैसेज बंद करो।', 'hi'],
	] as const)('%s', (text, language) => { expect(stopWord(text)).toEqual({ language }); });
	it.each([
		'the taxi can stop at the gate', 'Stop at the 7-Eleven please', 'Can we stop the massage early?', 'non-stop flight', 'one stop', 'no stop please', 'please dont stop', 'Stop 5', 'STOP 5️⃣', 'stop now?', 'cancel', 'Cancel my booking', 'end', 'no', 'ok', 'please', 'thank you', '', '   ', '🛑', '⛔️',
		'Bitte stoppen Sie am Hotel', 'Où est l’arrêt de bus ?', 'หยุดที่ไหน', 'หยุดแล้ว', '不要停止', 'Где остановка?', 'para dos personas', 'Fermate?', `stop ${'x'.repeat(80)}`,
	])('%j is an ordinary message', (text) => { expect(stopWord(text)).toBeNull(); });
	/** Each can answer something we or the chat ask: which floor, how many, shall we send it, is it enough, change or cancel. */
	it.each([
		'Baja', 'alto', 'para', 'Para, por favor', 'pare', 'Basta', 'Basta, grazie', 'no enviar', '停', '停。', '退订', 'बंद', 'बंद करें', 'बंद करो', 'band karo', 'Хватит', 'не присылайте', 'やめて', 'やめてください', '送らないでください', '보내지 마세요', 'ไม่ต้องส่งแล้ว',
		'abbestellen', 'keine Nachrichten', 'niente messaggi', 'cancellami',
	])('%j answers an ordinary question', (text) => { expect(stopWord(text)).toBeNull(); });
	it('nothing at all', () => { expect(stopWord(undefined)).toBeNull(); });
	it('is quick whatever someone writes', () => {
		const began = performance.now();
		for (const text of ['นะคะ'.repeat(15), 'please'.repeat(10), '요해요'.repeat(20), 'stop please'.repeat(5) + 'x']) expect(stopWord(text)).toBeNull();
		expect(performance.now() - began).toBeLessThan(500);
	});
});
