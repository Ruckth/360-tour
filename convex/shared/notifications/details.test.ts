import { describe, expect, it } from 'vitest';
import { chatLanguage, messageLocale, phoneChanged } from './details';

describe('chatLanguage', () => {
	it('takes a script the guest mostly wrote in, over the page', () => {
		for (const [words, locale] of [['สวัสดีค่ะ อยากจองห้อง', 'th'], ['मुझे कमरा चाहिए', 'hi'], ['Хочу забронировать', 'ru'], ['예약하고 싶어요', 'ko'],
			['予約したいです', 'ja'], ['我想订房间', 'zh-CN']] as const) expect(chatLanguage({ words, path: '/de/chat' })).toBe(locale);
	});

	it('takes the page language next, never an accent', () => {
		expect(chatLanguage({ words: 'Bonjour, je voudrais réserver', path: '/fr/chat' })).toBe('fr');
		expect(chatLanguage({ words: 'Wir möchten für zwei Nächte', path: '/de/chat' })).toBe('de');
		expect(chatLanguage({ words: 'Können Sie das für uns buchen?', path: '/de/chat?ref=1' })).toBe('de');
		expect(chatLanguage({ words: 'È in città?', path: '/it/chat' })).toBe('it');
		expect(chatLanguage({ words: 'yes please', path: '/fr/chat' })).toBe('fr');
	});

	it('takes the browser on an English page only when the words are not clearly English', () => {
		expect(chatLanguage({ words: 'Wir möchten für zwei Nächte', path: '/chat', browserLanguage: 'de-DE, de' })).toBe('de');
		expect(chatLanguage({ words: '', browserLanguage: 'fr-FR, fr, en' })).toBe('fr');
		expect(chatLanguage({ words: '20-22', browserLanguage: 'zh-CN' })).toBe('zh-CN');
	});

	it.each([
		'Is there a café near the villa? yes book it',
		'my name is André',
		'Is ตลาดน้ำ near the villa? yes please',
	])('guesses nothing for English: %s', (words) => {
		for (const browserLanguage of ['en-US', 'de-DE']) expect(chatLanguage({ words, path: '/chat', browserLanguage })).toBeUndefined();
	});

	it('writes no traditional Chinese as simplified, and says nothing when nothing says', () => {
		expect(chatLanguage({ words: '請問可以訂房間嗎', browserLanguage: 'zh-TW' })).toBeUndefined();
		expect(chatLanguage({ words: '', browserLanguage: 'zh-TW' })).toBeUndefined();
		expect(chatLanguage({ words: '' })).toBeUndefined();
	});
});

describe('messageLocale', () => {
	it('is the chosen language, else the noticed one, else English', () => {
		expect(messageLocale({ guestLocale: 'de', noticedLocale: 'fr' })).toBe('de');
		expect(messageLocale({ noticedLocale: 'fr' })).toBe('fr');
		expect(messageLocale({})).toBe('en');
	});
});

describe('phoneChanged', () => {
	it('tells another number from the same one typed differently', () => {
		expect(phoneChanged('+66810000001', '081 000 0001')).toBe(false);
		expect(phoneChanged('+66810000001', '+66810000002')).toBe(true);
		expect(phoneChanged('+66810000001', '')).toBe(true);
	});
});
