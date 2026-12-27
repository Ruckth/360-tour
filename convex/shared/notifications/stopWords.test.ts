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
		'STOP ℹ️', 'STOP ™', 'STOP™', '™️ stop ®', 'STOP ➡️', 'ⓈⓉⓄⓅ', 'Hello, please stop', 'Stop. Thank you very much!',
	])('%j: signs that turn into letters, and a greeting, change nothing', (text) => { expect(stopWord(text)).toEqual({}); });
	/** Two different ones in a row, and "don't write to me any more" in the forms people use. */
	it.each([
		['Stop, bitte keine Nachrichten mehr', 'de'], ['STOP! Unsubscribe me please. No more messages!!', 'en'], ['Please stop. Don’t message me again. Stop sending me these messages. No more updates, thank you.', 'en'], ['STOP, arrêtez les messages svp', 'fr'], ['Стоп. Не пишите мне', 'ru'], ['停止！不要再发消息了', 'zh-CN'],
		['Do not send me any more messages', 'en'], ['Please don’t contact me anymore', 'en'], ['Stop texting', 'en'], ['I don’t want any more messages', 'en'],
		['не пишите мне больше', 'ru'], ['Больше мне не пишите', 'ru'], ['Перестаньте мне писать!', 'ru'], ['Не присылайте мне больше сообщений, пожалуйста', 'ru'], ['Больше не пиши мне', 'ru'], ['не надо мне больше писать', 'ru'],
		['no me escriban más', 'es'], ['No me envien mas mensajes', 'es'], ['Por favor, dejen de escribirme', 'es'], ['No quiero recibir más mensajes', 'es'], ['ya no me manden mensajes', 'es'],
		['Schreiben Sie mir bitte nicht mehr', 'de'], ['Schreib mir nicht mehr', 'de'], ['Ich möchte keine Nachrichten mehr bekommen', 'de'], ['Hören Sie auf, mir zu schreiben', 'de'], ['Kontaktieren Sie mich nicht mehr', 'de'],
		['Ne m’écrivez plus', 'fr'], ['Ne m’envoyez plus de messages, merci', 'fr'], ['Arretez de m’ecrire', 'fr'], ['Je ne veux plus recevoir de messages', 'fr'],
		['Non scrivetemi più', 'it'], ['Per favore non mandatemi più messaggi', 'it'], ['Smettila di scrivermi', 'it'], ['Non voglio più ricevere messaggi', 'it'],
		['อย่าส่งข้อความมาอีก', 'th'], ['ไม่ต้องส่งมาอีกค่ะ', 'th'], ['ไม่อยากรับข้อความแล้วครับ', 'th'], ['ไม่ต้องส่งข้อความมาแล้ว', 'th'],
		['请不要再给我发消息了', 'zh-CN'], ['别再联系我', 'zh-CN'], ['請不要再傳訊息了', 'zh-CN'], ['不想再收到短信', 'zh-CN'],
		['もう連絡しないでください', 'ja'], ['これ以上メッセージを送らないでください', 'ja'], ['メッセージをやめてください', 'ja'], ['もうメッセージはいりません', 'ja'],
		['더 이상 메시지를 보내지 마세요', 'ko'], ['이제 연락하지 마세요', 'ko'], ['문자 그만 보내 주세요', 'ko'], ['더는 메시지 받고 싶지 않아요', 'ko'],
		['मुझे और मैसेज मत भेजिए', 'hi'], ['अब मैसेज भेजना बंद कर दीजिए', 'hi'], ['mujhe message mat bhejo', 'hi'],
	] as const)('%s: a stop too', (text, language) => { expect(stopWord(text)).toEqual({ language }); });
	it.each([
		'Stop messages about the spa, I still want the others', 'Stop. We take the 3 pm boat', 'Please don’t contact me before 9', 'Hello, please call me', 'Unsubscribe? No more messages?', 'No more towels please', 'Basta scrivermi', 'не надо писать', 'Не пишите мне до завтра', 'no me escriban a este número, usen el otro',
		'Schreiben Sie mir bitte', 'Schreiben Sie mir morgen nicht mehr als eine Nachricht', 'Écrivez-moi plus', 'Non scrivetemi in inglese', 'ไม่ต้องส่งมา', '别给我发', '不要给我发菜单', 'もう送りました', '더 이상 질문 없어요', 'मैसेज नहीं चाहिए', 'Thank you, hello', 'ⓅⓁⓈ',
	])('%j has something else in it', (text) => { expect(stopWord(text)).toBeNull(); });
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
		for (const text of ['นะคะ'.repeat(15), 'please'.repeat(10), '요해요'.repeat(20), 'stop please'.repeat(5) + 'x', 'stop bitte stop'.repeat(13) + 'x', '停止'.repeat(99) + 'x', '\uFDFA'.repeat(200)]) expect(stopWord(text)).toBeNull();
		expect(performance.now() - began).toBeLessThan(500);
	});
});
