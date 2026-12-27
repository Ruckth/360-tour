import { describe, expect, it } from 'vitest';
import { ALL_TEXTS, textName } from '../../convex/notifications/private/whatsapp/template';
import { TEXT_IDS } from '../../convex/notifications/private/whatsapp/texts';
import { askQuestion, countWords, languageWords, metaWords, setupWords, testWords, textGroups, textTitle, whyWords, type WhatsappText } from '../../src/components/admin/notifications/whatsappWords';
import { reasonWords, tryWords } from '../../src/components/admin/notifications/words';
import { staffDateTime } from '../../src/shared/format/dates';

const text = (id: WhatsappText['id'], language: WhatsappText['language'], state: WhatsappText['state'], code: string | null = null): WhatsappText =>
	({ id, language, name: textName(id), state, code, body: '', footer: '', button: null });
const at = Date.UTC(2027, 0, 4, 2), day = staffDateTime(at);

describe('where WhatsApp stands', () => {
	const words = (code: string | null, change: object = {}) => { const { title, next } = setupWords({ code, waiting: null, on: true, allowed: true, ...change }); return `${title} ${next}`; };

	it('every code of the server has words of its own, and none shows', () => {
		const codes = ['not_set_up', 'bad_keys', 'no_business_account', 'no_webhook', 'texts_not_sent', 'texts_not_read', 'texts_not_approved'];
		const said = codes.map((code) => words(code));
		expect(new Set(said).size).toBe(codes.length);
		for (const line of said) expect(line).not.toMatch(/_|undefined/);
	});

	it('is only called on when sending is on and the owner turned it on', () => {
		expect(words(null)).toMatch(/^On\. For guests who said yes/);
		expect(words(null, { allowed: false })).toMatch(/^Ready, but not turned on\./);
		expect(words(null, { on: false })).toBe('Ready. It starts when you press Start sending.');
		expect(words(null, { on: false, allowed: false })).toMatch(/^Ready, but not turned on\./);
	});

	it('does not say it waits for Meta when Meta has answered on every text', () => {
		expect(words('texts_not_approved', { waiting: 3 })).toMatch(/^Waiting for Meta\./);
		expect(words('texts_not_approved', { waiting: 0 })).toMatch(/^No text is approved\./);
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
		expect(testWords(null)).toBe('Sent to WhatsApp. Check the phone.');
		expect(testWords('no_answer')).toContain('it may still arrive');
		expect(metaWords('something_new')).toBe('Meta refused the request.');
	});

	it('on a booking: every reason of a try has words, and a failed one says why', () => {
		const unknown = reasonWords('something_new');
		for (const code of [...SENDS, 'no_yes', 'no_text', 'no_phone', 'value_missing', 'too_long', 'returned', 'not_delivered', 'address_dead', 'no_webhook', 'texts_not_read']) expect(reasonWords(code), code).not.toBe(unknown);
		expect(tryWords({ app: 'whatsapp', at, state: 'failed', code: 'not_on_app' })).toBe(`WhatsApp did not arrive ${day}: the number can't be reached there`);
		expect(tryWords({ app: 'email', at, state: 'failed', code: 'refused' })).toBe(`Email did not arrive ${day}`);
		expect(tryWords({ app: 'whatsapp', at, state: 'unsure', code: 'no_answer' })).toBe(`WhatsApp may have arrived ${day}`);
		expect(tryWords({ app: 'whatsapp', at, state: 'skipped', code: 'no_yes' })).toBe('WhatsApp not used: the guest has not said yes to WhatsApp');
	});
});
