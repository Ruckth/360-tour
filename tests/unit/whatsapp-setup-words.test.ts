import { describe, expect, it } from 'vitest';
import { ALL_TEXTS, textName } from '../../convex/notifications/private/whatsapp/template';
import { TEXT_IDS } from '../../convex/notifications/private/whatsapp/texts';
import { askQuestion, countWords, languageWords, metaWords, setupWords, testWords, textGroups, textTitle, whyWords, type WhatsappText } from '../../src/components/admin/notifications/whatsappWords';
import { notReadyWords, reasonWords, tryWords } from '../../src/components/admin/notifications/words';
import { staffDateTime } from '../../src/shared/format/dates';

const text = (id: WhatsappText['id'], language: WhatsappText['language'], state: WhatsappText['state'], code: string | null = null): WhatsappText =>
	({ id, language, name: textName(id), state, code, body: '', footer: '', button: null });
const at = Date.UTC(2027, 0, 4, 2), day = staffDateTime(at);

describe('where WhatsApp stands', () => {
	type Standing = Parameters<typeof setupWords>[0];
	const approved = ALL_TEXTS.map(({ id, language }) => text(id, language, 'approved'));
	const words = (code: string | null, change: Partial<Standing> = {}) => { const { title, next } = setupWords({ code, on: true, paused: false, allowed: true, language: 'guest', texts: approved, ...change }); return `${title} ${next}`; };

	it('every code of the server has words of its own, and none shows', () => {
		const codes = ['not_set_up', 'bad_keys', 'no_business_account', 'no_webhook', 'texts_not_sent', 'texts_not_known', 'texts_not_read', 'texts_not_approved'];
		const said = codes.map((code) => words(code));
		expect(new Set(said).size).toBe(codes.length);
		for (const line of said) expect(line).not.toMatch(/_|undefined/);
	});

	it('before Meta answered once, it does not speak of two days', () => {
		expect(words('texts_not_known')).toBe('Not ready. Meta has not told us yet where the texts stand. Until then the next app is used.');
		expect(words('texts_not_read')).toContain('for 2 days');
	});

	it('is only called on when sending is on and the owner turned it on', () => {
		expect(words(null)).toBe('On. For guests who said yes to it and read English, German, French or Thai. For everyone else the next app is used.');
		expect(words(null, { allowed: false })).toMatch(/^Ready, but not turned on\./);
		expect(words(null, { on: false })).toBe('Ready. It starts when you press Start sending.');
		expect(words(null, { on: false, allowed: false })).toMatch(/^Ready, but not turned on\./);
	});

	it('says that it is paused, also to someone who does not see the texts', () => {
		expect(words(null, { paused: true })).toMatch(/^On, but paused\. For guests who said yes/);
		expect(setupWords({ code: null, on: true, paused: true, allowed: true, language: 'guest', texts: null }).title).toBe('On, but paused.');
	});

	it('names only the languages guests can get, and says when texts are missing', () => {
		const texts = (states: Partial<Record<WhatsappText['language'], WhatsappText['state']>>, first?: WhatsappText['state']) => ALL_TEXTS.map(({ id, language }, index) => text(id, language, index === 0 && first ? first : states[language] ?? 'approved'));
		expect(words(null, { texts: texts({ en: 'waiting', de: 'refused', fr: 'waiting', th: 'waiting' }, 'approved') })).toBe('On. For guests who said yes to it and read English. Some texts are still missing. For those, and for everyone else, the next app is used.');
		expect(words(null, { texts: texts({ de: 'refused' }) })).toContain('read English, French or Thai. Some texts are still missing.');
		expect(words(null, { texts: texts({}, 'changed') })).toContain('read English, German, French or Thai. Some texts are still missing.');
		// Approved once, but the words changed since: none goes.
		expect(words(null, { texts: texts({ en: 'changed', de: 'changed', fr: 'changed', th: 'changed' }) })).toMatch(/^No text can be used\./);
	});

	it('with "Always English", only the English texts count', () => {
		const german = ALL_TEXTS.map(({ id, language }) => text(id, language, language === 'de' ? 'refused' : 'approved'));
		expect(words(null, { language: 'en', texts: german })).toBe('On. For guests who said yes to it, always in English. For everyone else the next app is used.');
		expect(words(null, { language: 'en', texts: ALL_TEXTS.map(({ id, language }) => text(id, language, language === 'en' ? 'waiting' : 'approved')) })).toMatch(/^No text can be used\./);
	});

	it('does not say it waits for Meta when Meta has answered on every text', () => {
		expect(words('texts_not_approved', { texts: [text('stay_after', 'en', 'waiting'), text('stay_after', 'de', 'refused')] })).toMatch(/^Waiting for Meta\./);
		expect(words('texts_not_approved', { texts: [text('stay_after', 'de', 'refused')] })).toMatch(/^No text is approved\./);
	});

	it('in the list of apps: not set up, or not ready now while Meta still has to answer', () => {
		expect(['not_set_up', 'bad_keys', 'no_business_account', 'no_webhook', 'texts_not_sent', null].map(notReadyWords)).toEqual(Array(6).fill('Not set up yet'));
		expect(['texts_not_known', 'texts_not_approved', 'texts_not_read'].map(notReadyWords)).toEqual(Array(3).fill('Not ready now'));
	});
});

describe('the texts', () => {
	it('every text has a title of its own', () => { expect(new Set(TEXT_IDS.map(textTitle)).size).toBe(TEXT_IDS.length); });

	it('what needs a look comes first, also in one text and in the count', () => {
		const texts = [text('stay_confirmed', 'en', 'approved'), text('stay_confirmed', 'de', 'approved'), text('stay_after', 'en', 'waiting'), text('stay_after', 'de', 'refused', 'scam')];
		expect(textGroups(texts).map(({ id }) => id)).toEqual(['stay_after', 'stay_confirmed']);
		expect(countWords(texts)).toBe('1 refused · 1 waiting for Meta · 2 approved');
		expect(languageWords(texts.slice(2)).map(({ words }) => words)).toEqual(['Refused: Deutsch', 'Waiting for Meta: English']);
		expect(languageWords(texts.slice(0, 2)).map(({ words }) => words)).toEqual(['Approved']);
		expect(textGroups(ALL_TEXTS.map(({ id, language }) => text(id, language, 'approved')))).toHaveLength(TEXT_IDS.length);
	});

	it('a refusal reads in words, with Meta’s code to look up', () => {
		expect(whyWords(text('stay_after', 'de', 'refused', 'promotional'))).toBe("Meta takes it for advertising. Meta's code: PROMOTIONAL.");
		expect(whyWords(text('stay_after', 'de', 'refused', 'meta_2388043'))).toBe("Meta did not take it. Meta's code: 2388043.");
		expect(whyWords(text('stay_after', 'de', 'refused', 'other'))).toBe('Meta did not accept it and gave no reason.');
		expect(whyWords(text('stay_after', 'de', 'waiting'))).toBe('');
	});

	it('the question says how many go', () => {
		expect([askQuestion(1).title, askQuestion(78).confirmLabel]).toEqual(['Send 1 text to Meta?', 'Send 78 texts']);
	});
});

describe('codes of sends', () => {
	/** `sendCode`, and what our own side answers before or instead of Meta. */
	const SENDS = ['guest_stopped', 'not_on_app', 'text_refused', 'no_access', 'account_problem', 'busy', 'held_back', 'not_allowed', 'refused', 'no_answer', 'not_started'];

	it('a test: no code shows, and a lost answer is not called a failure', () => {
		for (const code of [...SENDS, 'bad_number', 'no_text', 'not_set_up', 'texts_not_read']) expect(testWords(code)).not.toMatch(/_|undefined/);
		expect(testWords('texts_not_read')).not.toContain('refused');
		expect(testWords(null)).toBe('Sent to WhatsApp. Check the phone.');
		expect(testWords('no_answer')).toContain('it may still arrive');
		expect(metaWords('something_new')).toBe('Meta refused the request.');
	});

	it('on a booking: every reason of a try has words, and a failed one says why', () => {
		const unknown = reasonWords('something_new');
		for (const code of [...SENDS, 'no_yes', 'no_text', 'no_phone', 'value_missing', 'too_long', 'returned', 'not_delivered', 'address_dead', 'no_webhook', 'texts_not_known', 'texts_not_read']) expect(reasonWords(code), code).not.toBe(unknown);
		expect(tryWords({ app: 'whatsapp', at, state: 'failed', code: 'not_on_app' })).toBe(`WhatsApp did not arrive ${day}: the number can't be reached there`);
		expect(tryWords({ app: 'email', at, state: 'failed', code: 'refused' })).toBe(`Email did not arrive ${day}`);
		expect(tryWords({ app: 'whatsapp', at, state: 'unsure', code: 'no_answer' })).toBe(`WhatsApp may have arrived ${day}`);
		expect(tryWords({ app: 'whatsapp', at, state: 'skipped', code: 'no_yes' })).toBe('WhatsApp not used: the guest has not said yes to WhatsApp');
	});
});
