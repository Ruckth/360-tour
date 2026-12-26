import { describe, expect, it } from 'vitest';
import { chatLanguage, phoneChanged } from './details';

describe('chatLanguage', () => {
	it('reads what the guest wrote first, then the page, then the browser', () => {
		expect(chatLanguage({ words: 'สวัสดี', path: '/de/chat' })).toBe('th');
		expect(chatLanguage({ words: 'Was kostet das?', path: '/chat' })).toBe('de');
		expect(chatLanguage({ words: 'ok yes', path: '/it/chat', browserLanguage: 'fr-FR' })).toBe('it');
		expect(chatLanguage({ words: 'ok yes', path: '/chat', browserLanguage: 'fr-FR' })).toBe('en');
		expect(chatLanguage({ words: '', browserLanguage: 'fr-FR, fr, en' })).toBe('fr');
		expect(chatLanguage({ words: '20-22', browserLanguage: 'zh-CN' })).toBe('zh-CN');
		expect(chatLanguage({ words: '', browserLanguage: 'zh-TW' })).toBeUndefined();
		expect(chatLanguage({ words: '' })).toBeUndefined();
	});
});

describe('phoneChanged', () => {
	it('tells another number from the same one typed differently', () => {
		expect(phoneChanged('+66810000001', '081 000 0001')).toBe(false);
		expect(phoneChanged('+66810000001', '+66810000002')).toBe(true);
		expect(phoneChanged('+66810000001', '')).toBe(true);
	});
});
