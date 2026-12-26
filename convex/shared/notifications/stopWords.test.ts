import { describe, expect, it } from 'vitest';
import { stopWord } from './stopWords';

describe('stopWord', () => {
	it.each(['STOP', 'stop', 'Stop.', ' stop ', '“STOP”', 'STOP!!!', 'ＳＴＯＰ', 'stop 🙏', '*STOP*', 'stop\n'])('%j is a stop in any language', (text) => {
		expect(stopWord(text)).toEqual({});
	});
	it.each([
		['Please stop', 'en'], ['Don’t message me!', 'en'], ['Unsubscribe', 'en'], ['หยุด', 'th'], ['หยุดส่งข้อความ', 'th'], ['停止', 'zh-CN'], ['退订。', 'zh-CN'], ['配信停止', 'ja'], ['ストップ', 'ja'],
		['수신거부', 'ko'], ['그만!', 'ko'], ['СТОП', 'ru'], ['Отписаться', 'ru'], ['Stopp', 'de'], ['Bitte keine Nachrichten mehr.', 'de'], ['ARRÊT', 'fr'], ['Arrêtez !', 'fr'],
		['Basta', 'es'], ['No más mensajes', 'es'], ['Fermate', 'it'], ['रोकें', 'hi'], ['बंद करो।', 'hi'],
	] as const)('%s', (text, language) => { expect(stopWord(text)).toEqual({ language }); });
	it.each([
		'the taxi can stop at the gate', 'Stop at the 7-Eleven please', 'Can we stop the massage early?', 'non-stop flight', 'one stop', 'Stop 5', 'cancel', 'Cancel my booking', 'end', 'no', 'ok', '', '   ', '🛑',
		'Bitte stoppen Sie am Hotel', 'Où est l’arrêt de bus ?', 'หยุดที่ไหน', '不要停止', 'Где остановка?', 'para dos personas', 'बंद?', 'Basta?', `stop ${'x'.repeat(80)}`,
	])('%j is an ordinary message', (text) => { expect(stopWord(text)).toBeNull(); });
	it('nothing at all', () => { expect(stopWord(undefined)).toBeNull(); });
});
